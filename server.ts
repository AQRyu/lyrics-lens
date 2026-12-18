import 'dotenv/config';
import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import { GoogleGenAI, Modality, type LiveServerMessage } from '@google/genai';
import {
  ANNOTATION_MODEL,
  BATCH_ANNOTATION_SCHEMA,
  LIVE_TRANSCRIPTION_MODEL,
  SINGLE_LINE_ANNOTATION_SCHEMA,
  buildBatchSystemInstruction,
  buildSingleLineSystemInstruction,
} from './src/shared/geminiSchemas.ts';
import type { LrcLine } from './src/shared/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT) || 3000;
const LRCLIB_USER_AGENT = 'LyricLens v1.0 (https://lrclib.net)';

function getApiKey(): string {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key) {
    throw new Error(
      'GEMINI_API_KEY is not configured. Add it in Google AI Studio Settings > Secrets.'
    );
  }
  return key;
}

// Shared module-scope Gemini clients
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: { 'User-Agent': 'aistudio-build' },
  },
});

// Dedicated v1beta client for Live API (BidiGenerateContent)
const liveAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: { 'User-Agent': 'aistudio-build' },
  },
});

async function withRetry<T>(fn: () => Promise<T>, maxAttempts = 3): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err: unknown) {
      lastError = err;
      const status =
        typeof err === 'object' && err !== null && 'status' in err
          ? Number((err as { status?: number }).status)
          : 0;
      const retryable = status === 429 || status === 503 || status === 500;
      if (!retryable || attempt === maxAttempts) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 400 * Math.pow(2, attempt - 1)));
    }
  }
  throw lastError;
}

function formatGeminiError(err: unknown): { status: number; message: string } {
  const rawMessage = err instanceof Error ? err.message : String(err);
  if (rawMessage.includes('API_KEY_INVALID') || rawMessage.includes('PERMISSION_DENIED')) {
    return {
      status: 403,
      message: 'Gemini API key was rejected. Check your key in Settings > Secrets.',
    };
  }
  if (rawMessage.includes('RESOURCE_EXHAUSTED') || rawMessage.includes('429')) {
    return {
      status: 429,
      message: 'Gemini API rate limit reached. Please wait a moment and try again.',
    };
  }
  if (rawMessage.includes('GEMINI_API_KEY is not configured')) {
    return { status: 500, message: rawMessage };
  }
  return {
    status: 502,
    message: rawMessage || 'Unexpected error communicating with Gemini API.',
  };
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  // Health check
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      hasApiKey: Boolean(process.env.GEMINI_API_KEY?.trim()),
      models: {
        annotation: ANNOTATION_MODEL,
        liveTranscription: LIVE_TRANSCRIPTION_MODEL,
      },
    });
  });

  // LRCLIB precise lookup (/api/get) with /api/search fallback
  app.get('/api/lrclib/lookup', async (req, res) => {
    const trackName = String(req.query.track_name ?? '').trim();
    const artistName = String(req.query.artist_name ?? '').trim();
    const durationRaw = req.query.duration ? Number(req.query.duration) : undefined;
    const queryFallback = String(req.query.q ?? '').trim();

    if (!trackName && !queryFallback) {
      res.status(400).json({ error: 'Provide track_name or q query parameter.' });
      return;
    }

    try {
      // Try exact /api/get when both track_name and artist_name are provided
      if (trackName && artistName) {
        const getParams = new URLSearchParams({
          track_name: trackName,
          artist_name: artistName,
        });
        if (durationRaw && Number.isFinite(durationRaw) && durationRaw > 0) {
          getParams.set('duration', String(Math.round(durationRaw)));
        }

        const getRes = await fetch(`https://lrclib.net/api/get?${getParams.toString()}`, {
          headers: { 'User-Agent': LRCLIB_USER_AGENT },
        });
        if (getRes.ok) {
          const item = await getRes.json();
          if (item && (item.syncedLyrics || item.plainLyrics)) {
            res.json({ match: item, candidates: [item] });
            return;
          }
        }
      }

      // Fallback to /api/search
      const searchParams = new URLSearchParams();
      if (queryFallback) {
        searchParams.set('q', queryFallback);
      } else {
        searchParams.set('q', [artistName, trackName].filter(Boolean).join(' '));
      }

      const searchRes = await fetch(`https://lrclib.net/api/search?${searchParams.toString()}`, {
        headers: { 'User-Agent': LRCLIB_USER_AGENT },
      });

      if (!searchRes.ok) {
        res.status(searchRes.status).json({ error: `LRCLIB search failed (${searchRes.status}).` });
        return;
      }

      const candidates = (await searchRes.json()) as Array<{
        syncedLyrics?: string | null;
        plainLyrics?: string | null;
      }>;
      const syncedFirst = [
        ...candidates.filter((c) => Boolean(c.syncedLyrics)),
        ...candidates.filter((c) => !c.syncedLyrics && Boolean(c.plainLyrics)),
      ];

      res.json({
        match: syncedFirst[0] ?? null,
        candidates: syncedFirst.slice(0, 12),
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Failed to reach lrclib.net.',
      });
    }
  });

  // LRCLIB broad search endpoint
  app.get('/api/lrclib/search', async (req, res) => {
    const q = String(req.query.q ?? '').trim();
    if (!q) {
      res.status(400).json({ error: 'Search query q is required.' });
      return;
    }

    try {
      const params = new URLSearchParams({ q });
      const lrclibRes = await fetch(`https://lrclib.net/api/search?${params.toString()}`, {
        headers: { 'User-Agent': LRCLIB_USER_AGENT },
      });
      if (!lrclibRes.ok) {
        res.status(lrclibRes.status).json({ error: `LRCLIB error (${lrclibRes.status}).` });
        return;
      }
      const list = await lrclibRes.json();
      res.json({ results: Array.isArray(list) ? list.slice(0, 15) : [] });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Failed to search lrclib.net.',
      });
    }
  });

  // Mode A: Single batch call to gemini-4-hydrogen with Structured Output JSON Schema
  app.post('/api/annotate/batch', async (req, res) => {
    try {
      getApiKey();
      const { lines, targetLanguage = 'English', trackTitle, artist } = req.body as {
        lines?: LrcLine[];
        targetLanguage?: string;
        trackTitle?: string;
        artist?: string;
      };

      if (!Array.isArray(lines) || lines.length === 0) {
        res.status(400).json({ error: 'lines must be a non-empty array of LrcLine objects.' });
        return;
      }

      const safeLines = lines.slice(0, 220).map((l) => ({
        startTimeMs: Math.max(0, Math.round(Number(l.startTimeMs) || 0)),
        original: String(l.original ?? '').trim(),
      }));

      const promptLines = JSON.stringify(safeLines);
      const trackContext = [trackTitle, artist].filter(Boolean).join(' — ');
      const inputPrompt = `${trackContext ? `Song: ${trackContext}\n` : ''}Target Translation Language: ${targetLanguage}\n\nAnnotate all ${safeLines.length} timestamped lyric lines below in one batch:\n${promptLines}`;

      const interaction = await withRetry(() =>
        ai.interactions.create({
          model: ANNOTATION_MODEL,
          input: inputPrompt,
          system_instruction: buildBatchSystemInstruction(targetLanguage),
          generation_config: {
            thinking_level: 'low',
          },
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: BATCH_ANNOTATION_SCHEMA,
          },
          store: false,
        })
      );

      const rawText = interaction.output_text?.trim();
      if (!rawText) {
        res.status(502).json({ error: 'Empty structured response from Gemini.' });
        return;
      }

      const parsed = JSON.parse(rawText) as {
        detectedLanguage: string;
        pronunciationSystem: string;
        lines: Array<{
          startTimeMs: number;
          original: string;
          pronunciation: string;
          translation: string;
        }>;
      };

      // Guarantee timestamp alignment even if the model subtly alters a millisecond value
      const alignedLines = safeLines.map((inputLine, idx) => {
        const modelLine = parsed.lines?.[idx];
        return {
          startTimeMs: inputLine.startTimeMs,
          original: inputLine.original,
          pronunciation: modelLine?.pronunciation ?? '',
          translation: modelLine?.translation ?? '',
        };
      });

      res.json({
        detectedLanguage: parsed.detectedLanguage || 'Auto-detected',
        pronunciationSystem: parsed.pronunciationSystem || 'Romanization',
        lines: alignedLines,
      });
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // Mode B: Annotate finalized live lyric line with previous 2 lines of context
  app.post('/api/annotate/line', async (req, res) => {
    try {
      getApiKey();
      const { line, previousLines = [], targetLanguage = 'English' } = req.body as {
        line?: string;
        previousLines?: string[];
        targetLanguage?: string;
      };

      const cleanedLine = String(line ?? '').trim();
      if (!cleanedLine) {
        res.status(400).json({ error: 'line text is required.' });
        return;
      }

      const contextLines = Array.isArray(previousLines)
        ? previousLines.slice(-2).map((l) => String(l).trim()).filter(Boolean)
        : [];

      const prompt = [
        contextLines.length > 0
          ? `Previous lines for context:\n${contextLines.map((l, i) => `${i + 1}. ${l}`).join('\n')}`
          : 'Previous lines for context: (start of song)',
        `\nTarget Translation Language: ${targetLanguage}`,
        `Newly finalized line to annotate:\n${cleanedLine}`,
      ].join('\n');

      const interaction = await withRetry(() =>
        ai.interactions.create({
          model: ANNOTATION_MODEL,
          input: prompt,
          system_instruction: buildSingleLineSystemInstruction(targetLanguage),
          generation_config: {
            thinking_level: 'low',
          },
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: SINGLE_LINE_ANNOTATION_SCHEMA,
          },
          store: false,
        })
      );

      const rawText = interaction.output_text?.trim();
      if (!rawText) {
        res.status(502).json({ error: 'Empty annotation response from Gemini.' });
        return;
      }

      const parsed = JSON.parse(rawText);
      res.json(parsed);
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // HTTP server + WebSocket bridge for Mode B Live Audio Transcription
  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    const reqUrl = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`);
    if (reqUrl.pathname === '/ws/transcribe-live') {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    }
  });

  wss.on('connection', async (clientWs: WebSocket) => {
    let liveSession: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;
    let isClosing = false;

    const sendSafe = (payload: Record<string, unknown>) => {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    try {
      getApiKey();
      sendSafe({ type: 'status', status: 'connecting' });

      liveSession = await liveAi.live.connect({
        model: LIVE_TRANSCRIPTION_MODEL,
        config: {
          responseModalities: [Modality.TEXT],
          inputAudioTranscription: {
            languageCodes: [], // Empty array for automatic language detection
          },
        },
        callbacks: {
          onopen: () => {
            sendSafe({ type: 'status', status: 'listening', model: LIVE_TRANSCRIPTION_MODEL });
          },
          onmessage: (message: LiveServerMessage) => {
            const content = message.serverContent as
              | {
                  interimInputTranscription?: { text?: string };
                  inputTranscription?: { text?: string };
                  modelTurn?: { parts?: Array<{ text?: string }> };
                }
              | undefined;

            if (content?.interimInputTranscription?.text) {
              sendSafe({
                type: 'interim',
                text: content.interimInputTranscription.text,
              });
            }

            if (content?.inputTranscription?.text) {
              sendSafe({
                type: 'final',
                text: content.inputTranscription.text,
              });
            }
          },
          onerror: (event: unknown) => {
            if (!isClosing) {
              const msg =
                event instanceof Error
                  ? event.message
                  : typeof event === 'object' && event !== null && 'message' in event
                    ? String((event as { message: unknown }).message)
                    : 'Gemini Live WebSocket error';
              sendSafe({ type: 'error', message: msg });
            }
          },
          onclose: () => {
            if (!isClosing) {
              sendSafe({ type: 'closed' });
            }
          },
        },
      });
    } catch (err) {
      const formatted = formatGeminiError(err);
      sendSafe({ type: 'error', message: formatted.message });
      clientWs.close();
      return;
    }

    clientWs.on('message', (raw) => {
      if (!liveSession) return;
      try {
        const msg = JSON.parse(raw.toString()) as { type?: string; data?: string };
        if (msg.type === 'audio' && msg.data) {
          liveSession.sendRealtimeInput({
            audio: {
              data: msg.data,
              mimeType: 'audio/pcm;rate=16000',
            },
          });
        }
      } catch {
        // Ignore malformed PCM frames
      }
    });

    clientWs.on('close', () => {
      isClosing = true;
      try {
        liveSession?.close();
      } catch {
        // Ignore close cleanup errors
      }
      liveSession = null;
    });
  });

  // Mount Vite dev middleware or static production build
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`LyricLens server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start LyricLens server:', err);
  process.exit(1);
});
