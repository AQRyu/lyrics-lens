import 'dotenv/config';
import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import { GoogleGenAI, Modality, type LiveServerMessage } from '@google/genai';
import {
  ANNOTATION_MODEL,
  ANNOTATION_MODELS,
  BATCH_ANNOTATION_SCHEMA,
  LIVE_TRANSCRIPTION_MODEL,
  SINGLE_LINE_ANNOTATION_SCHEMA,
  TITLE_RESOLUTION_SCHEMA,
  TITLE_RESOLUTION_SYSTEM_INSTRUCTION,
  buildBatchSystemInstruction,
  buildSingleLineSystemInstruction,
  getModelChain,
  type AnnotationModelSpec,
} from './src/shared/geminiSchemas.ts';
import { extractYouTubeVideoId } from './src/shared/lrcParser.ts';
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

const modelCooldownUntil = new Map<string, number>();

function isRateLimitError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  const status =
    typeof err === 'object' && err !== null && 'status' in err
      ? Number((err as { status?: number }).status)
      : 0;
  return (
    status === 429 ||
    msg.includes('429') ||
    msg.includes('Rate limit') ||
    msg.includes('RESOURCE_EXHAUSTED')
  );
}

/**
 * Runs a Gemini interaction across the ordered model pool (auto-failover).
 * Skips models recently rate-limited (429) and automatically falls back to the next
 * available model if one hits quota or transient server errors.
 */
async function runWithModelFallback<T>(params: {
  preferredModel?: string;
  onModelTry?: (spec: AnnotationModelSpec, isFailover: boolean) => void;
  execute: (spec: AnnotationModelSpec) => Promise<T>;
}): Promise<{ data: T; usedModel: string }> {
  const fullChain = getModelChain(params.preferredModel);
  const now = Date.now();
  const ready = fullChain.filter((m) => (modelCooldownUntil.get(m.id) ?? 0) <= now);
  const cooling = fullChain.filter((m) => (modelCooldownUntil.get(m.id) ?? 0) > now);

  // If user explicitly picked a model, still try it first unless it's in 'auto' mode
  const ordered =
    !params.preferredModel || params.preferredModel === 'auto'
      ? ready.length > 0
        ? [...ready, ...cooling]
        : fullChain
      : [fullChain[0], ...ready.filter((m) => m.id !== fullChain[0].id), ...cooling.filter((m) => m.id !== fullChain[0].id)];

  let lastError: unknown;
  for (let i = 0; i < ordered.length; i++) {
    const spec = ordered[i];
    params.onModelTry?.(spec, i > 0);
    try {
      const data = await params.execute(spec);
      modelCooldownUntil.delete(spec.id);
      return { data, usedModel: spec.id };
    } catch (err: unknown) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const status =
        typeof err === 'object' && err !== null && 'status' in err
          ? Number((err as { status?: number }).status)
          : 0;

      // Invalid API key / auth failure affects all models equally — fail immediately
      if (status === 403 || msg.includes('API_KEY_INVALID') || msg.includes('PERMISSION_DENIED')) {
        throw err;
      }

      if (isRateLimitError(err)) {
        const cooldownMs = msg.includes('per day') ? 30 * 60 * 1000 : 2 * 60 * 1000;
        modelCooldownUntil.set(spec.id, Date.now() + cooldownMs);
      }

      if (i === ordered.length - 1) {
        throw err;
      }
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
  if (rawMessage.includes('RESOURCE_EXHAUSTED') || rawMessage.includes('429') || rawMessage.includes('Rate limit')) {
    return {
      status: 429,
      message:
        'All available Gemini Free Tier models have reached their rate limit. Try again shortly or upgrade your API key tier.',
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

const resolvedTitleCache = new Map<
  string,
  { originalTitle: string; originalArtist: string; searchQueries: string[] }
>();

/**
 * Extracts native-script (Chinese / Japanese / Korean) song title candidates from a YouTube video's
 * public description line (e.g. "[Vietsub + Pinyin] ... / 我借人间二两墨 - L (桃籽), 周林枫")
 * at zero API cost before falling back to Gemini title resolution.
 */
async function extractNativeQueriesFromYouTube(videoId: string): Promise<{
  queries: string[];
  originalTitle?: string;
  originalArtist?: string;
}> {
  if (!videoId || !/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return { queries: [] };
  try {
    const res = await fetch(`https://www.youtube.com/watch?v=${videoId}`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return { queries: [] };
    const html = await res.text();
    const descMatch = html.match(/"attributedDescription":\{"content":"((?:[^"\\]|\\.)*)"/);
    if (!descMatch) return { queries: [] };
    const fullDesc = JSON.parse(`"${descMatch[1]}"`) as string;
    const firstLines = fullDesc.split(/\r?\n/).slice(0, 4).join(' / ');

    // Split on common separators and look for segments containing CJK/Kana/Hangul characters
    const segments = firstLines
      .split(/[\/|｜\n]/)
      .map((s) => s.trim())
      .filter(Boolean);

    const nativeQueries: string[] = [];
    let originalTitle: string | undefined;
    let originalArtist: string | undefined;

    for (const seg of segments) {
      if (!/[\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]/.test(seg)) continue;
      // Handle "Song Title - Artist" or "Song Title — Artist"
      const dashParts = seg.split(/\s*[-–—]\s*/).map((p) => p.trim()).filter(Boolean);
      if (dashParts.length >= 2 && /[\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]/.test(dashParts[0])) {
        const cleanSong = dashParts[0].replace(/[《》「」『』【】]/g, '').trim();
        const cleanArtist = dashParts[1].split(/[,，、&]/)[0].trim();
        if (cleanSong.length >= 2) {
          originalTitle ??= cleanSong;
          originalArtist ??= cleanArtist;
          nativeQueries.push(cleanSong);
          if (cleanArtist) nativeQueries.push(`${cleanSong} ${cleanArtist}`);
        }
      } else {
        const cleaned = seg.replace(/[《》「」『』【】]/g, '').trim();
        if (cleaned.length >= 2 && cleaned.length <= 40) {
          originalTitle ??= cleaned;
          nativeQueries.push(cleaned);
        }
      }
    }

    return {
      queries: Array.from(new Set(nativeQueries)),
      originalTitle,
      originalArtist,
    };
  } catch {
    return { queries: [] };
  }
}

async function resolveLocalizedTitleWithGemini(rawTitle: string): Promise<{
  originalTitle: string;
  originalArtist: string;
  searchQueries: string[];
} | null> {
  const key = rawTitle.trim().toLowerCase();
  if (resolvedTitleCache.has(key)) {
    return resolvedTitleCache.get(key)!;
  }
  if (!process.env.GEMINI_API_KEY?.trim()) return null;
  try {
    const { data: interaction } = await runWithModelFallback({
      preferredModel: 'auto',
      execute: (spec) =>
        ai.interactions.create({
          model: spec.id,
          input: `Identify the original song title, artist, and best LRCLIB search queries for this video title:\n${rawTitle}`,
          system_instruction: TITLE_RESOLUTION_SYSTEM_INSTRUCTION,
          generation_config: { thinking_level: spec.thinkingLevel },
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: TITLE_RESOLUTION_SCHEMA,
          },
          store: false,
        }),
    });
    const text = interaction.output_text?.trim();
    if (!text) return null;
    const parsed = JSON.parse(text) as {
      originalTitle: string;
      originalArtist: string;
      searchQueries: string[];
    };
    resolvedTitleCache.set(key, parsed);
    return parsed;
  } catch {
    return null;
  }
}

async function queryLrclibSearch(q: string) {
  const searchRes = await fetch(
    `https://lrclib.net/api/search?${new URLSearchParams({ q }).toString()}`,
    { headers: { 'User-Agent': LRCLIB_USER_AGENT } }
  );
  if (!searchRes.ok) return [];
  const list = (await searchRes.json()) as Array<{
    id: number;
    trackName: string;
    artistName: string;
    syncedLyrics?: string | null;
    plainLyrics?: string | null;
    duration?: number;
  }>;
  if (!Array.isArray(list)) return [];
  return [
    ...list.filter((c) => Boolean(c.syncedLyrics)),
    ...list.filter((c) => !c.syncedLyrics && Boolean(c.plainLyrics)),
  ];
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
        annotationPool: ANNOTATION_MODELS.map((m) => m.id),
        liveTranscription: LIVE_TRANSCRIPTION_MODEL,
      },
    });
  });

  // YouTube oEmbed metadata lookup for pasted YouTube URLs
  app.get('/api/youtube/oembed', async (req, res) => {
    const rawUrl = String(req.query.url ?? '').trim();
    const videoId = extractYouTubeVideoId(rawUrl);
    if (!videoId) {
      res.status(400).json({ error: 'Invalid YouTube video URL or ID.' });
      return;
    }

    try {
      const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;
      const oembedRes = await fetch(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`
      );
      if (!oembedRes.ok) {
        res.status(oembedRes.status).json({ error: 'Could not fetch YouTube video metadata.' });
        return;
      }
      const data = (await oembedRes.json()) as {
        title?: string;
        author_name?: string;
        thumbnail_url?: string;
      };
      res.json({
        videoId,
        canonicalUrl,
        title: data.title || `YouTube Video (${videoId})`,
        authorName: data.author_name || '',
        thumbnailUrl: data.thumbnail_url || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Failed to fetch YouTube metadata.',
      });
    }
  });

  // LRCLIB precise lookup (/api/get) with /api/search + YouTube description + Gemini native-title resolution fallback
  app.get('/api/lrclib/lookup', async (req, res) => {
    const trackName = String(req.query.track_name ?? '').trim();
    const artistName = String(req.query.artist_name ?? '').trim();
    const durationRaw = req.query.duration ? Number(req.query.duration) : undefined;
    const queryFallback = String(req.query.q ?? '').trim();
    const rawTitle = String(req.query.raw_title ?? '').trim() || queryFallback || trackName;
    const videoId = String(req.query.video_id ?? '').trim();

    if (!trackName && !queryFallback) {
      res.status(400).json({ error: 'Provide track_name or q query parameter.' });
      return;
    }

    try {
      // 1. Try exact /api/get when both track_name and artist_name are provided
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

      let candidates: Awaited<ReturnType<typeof queryLrclibSearch>> = [];
      let resolvedMeta: {
        originalTitle: string;
        originalArtist: string;
        matchedQuery: string;
      } | null = null;

      const hasNativeScript = /[\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]/.test(
        `${trackName} ${rawTitle}`
      );

      // 2. Zero-quota YouTube description extraction FIRST when video title is Latin/translated (e.g. Vietsub/Engsub)
      //    so LRCLIB matches the original Chinese/Japanese/Korean lyrics rather than a translated fan upload.
      if (videoId && !hasNativeScript) {
        const ytNative = await extractNativeQueriesFromYouTube(videoId);
        for (const q of ytNative.queries) {
          const found = await queryLrclibSearch(q);
          if (found.length > 0) {
            candidates = found;
            resolvedMeta = {
              originalTitle: ytNative.originalTitle || found[0].trackName,
              originalArtist: ytNative.originalArtist || found[0].artistName,
              matchedQuery: q,
            };
            break;
          }
        }
      }

      // 3. Fallback to /api/search with the provided title/query
      if (candidates.length === 0) {
        const initialQuery = queryFallback || [artistName, trackName].filter(Boolean).join(' ');
        candidates = await queryLrclibSearch(initialQuery);
      }

      // 4. Smart fallback: resolve original native song title & artist via gemini-4-hydrogen and retry LRCLIB
      if (candidates.length === 0 && rawTitle) {
        const resolved = await resolveLocalizedTitleWithGemini(rawTitle);
        if (resolved) {
          const queries = Array.from(
            new Set([
              ...resolved.searchQueries,
              resolved.originalTitle,
              `${resolved.originalArtist} ${resolved.originalTitle}`.trim(),
            ])
          ).filter(Boolean);

          for (const q of queries) {
            const found = await queryLrclibSearch(q);
            if (found.length > 0) {
              candidates = found;
              resolvedMeta = {
                originalTitle: resolved.originalTitle,
                originalArtist: resolved.originalArtist,
                matchedQuery: q,
              };
              break;
            }
          }
        }
      }

      res.json({
        match: candidates[0] ?? null,
        candidates: candidates.slice(0, 12),
        resolvedMeta,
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

  // Helper: deduplicate repeated chorus lines before sending to Gemini, then map back to all timestamps
  function deduplicateLrcLines(lines: LrcLine[]) {
    const safeLines = lines.slice(0, 220).map((l) => ({
      startTimeMs: Math.max(0, Math.round(Number(l.startTimeMs) || 0)),
      original: String(l.original ?? '').trim(),
    }));
    const seen = new Map<string, { startTimeMs: number; original: string }>();
    for (const item of safeLines) {
      if (item.original && !seen.has(item.original)) {
        seen.set(item.original, item);
      }
    }
    return { safeLines, uniqueLines: Array.from(seen.values()) };
  }

  function mapAnnotationsBack(
    safeLines: Array<{ startTimeMs: number; original: string }>,
    uniqueLines: Array<{ startTimeMs: number; original: string }>,
    parsed: {
      detectedLanguage?: string;
      pronunciationSystem?: string;
      lines?: Array<{
        startTimeMs?: number;
        original?: string;
        pronunciation?: string;
        translation?: string;
      }>;
    }
  ) {
    const byOriginal = new Map<string, { pronunciation: string; translation: string }>();
    uniqueLines.forEach((u, idx) => {
      const m = parsed.lines?.[idx];
      if (m) {
        byOriginal.set(u.original, {
          pronunciation: m.pronunciation ?? '',
          translation: m.translation ?? '',
        });
      }
    });
    // Also index by model's returned original string as secondary lookup
    for (const m of parsed.lines ?? []) {
      if (m.original && !byOriginal.has(m.original)) {
        byOriginal.set(m.original, {
          pronunciation: m.pronunciation ?? '',
          translation: m.translation ?? '',
        });
      }
    }

    return {
      detectedLanguage: parsed.detectedLanguage || 'Auto-detected',
      pronunciationSystem: parsed.pronunciationSystem || 'Romanization',
      lines: safeLines.map((src) => {
        const hit = byOriginal.get(src.original);
        return {
          startTimeMs: src.startTimeMs,
          original: src.original,
          pronunciation: hit?.pronunciation ?? '',
          translation: hit?.translation ?? '',
        };
      }),
    };
  }

  // Mode A (SSE Progress Wrapper): Runs structured-output Gemini with smart multi-model auto-failover
  // while emitting 2s SSE progress & keepalive events so reverse proxies never time out.
  app.post('/api/annotate/batch-stream', async (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    let clientClosed = false;
    res.on('close', () => {
      if (!res.writableEnded) {
        clientClosed = true;
      }
    });

    const writeEvent = (eventName: string, payload: unknown) => {
      if (clientClosed || res.writableEnded) return;
      res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
    };

    const startedAt = Date.now();
    let totalCount = 0;
    let uniqueCount = 0;
    let activeModelId: string = ANNOTATION_MODEL;

    const progressTicker = setInterval(() => {
      if (!clientClosed && !res.writableEnded) {
        const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
        writeEvent('progress', {
          stage: 'annotating',
          model: activeModelId,
          elapsedSec,
          totalLines: totalCount,
          uniqueLines: uniqueCount,
        });
      }
    }, 2000);

    try {
      getApiKey();
      const {
        lines,
        targetLanguage = 'English',
        trackTitle,
        artist,
        model = 'auto',
      } = req.body as {
        lines?: LrcLine[];
        targetLanguage?: string;
        trackTitle?: string;
        artist?: string;
        model?: string;
      };

      if (!Array.isArray(lines) || lines.length === 0) {
        writeEvent('error', { error: 'lines must be a non-empty array of LrcLine objects.' });
        res.end();
        return;
      }

      const { safeLines, uniqueLines } = deduplicateLrcLines(lines);
      if (uniqueLines.length === 0) {
        writeEvent('error', { error: 'No non-empty lyric lines were provided.' });
        res.end();
        return;
      }

      totalCount = safeLines.length;
      uniqueCount = uniqueLines.length;

      const trackContext = [trackTitle, artist].filter(Boolean).join(' — ');
      const inputPrompt = `${trackContext ? `Song: ${trackContext}\n` : ''}Target Translation Language: ${targetLanguage}\n\nAnnotate all ${uniqueLines.length} unique lyric lines below in one batch:\n${JSON.stringify(uniqueLines)}`;

      const { data: interaction, usedModel } = await runWithModelFallback({
        preferredModel: model,
        onModelTry: (spec, isFailover) => {
          activeModelId = spec.id;
          writeEvent('progress', {
            stage: isFailover ? 'failover' : 'annotating',
            model: spec.id,
            elapsedSec: Math.round((Date.now() - startedAt) / 1000),
            totalLines: totalCount,
            uniqueLines: uniqueCount,
          });
        },
        execute: (spec) =>
          ai.interactions.create({
            model: spec.id,
            input: inputPrompt,
            system_instruction: buildBatchSystemInstruction(targetLanguage),
            generation_config: {
              thinking_level: spec.thinkingLevel,
            },
            response_format: {
              type: 'text',
              mime_type: 'application/json',
              schema: BATCH_ANNOTATION_SCHEMA,
            },
            store: false,
          }),
      });

      if (clientClosed) return;

      const trimmed = interaction.output_text?.trim();
      if (!trimmed) {
        writeEvent('error', { error: 'Empty structured response from Gemini.' });
        res.end();
        return;
      }

      const parsed = JSON.parse(trimmed);
      const result = {
        ...mapAnnotationsBack(safeLines, uniqueLines, parsed),
        usedModel,
      };
      writeEvent('complete', result);
      res.end();
    } catch (err) {
      const formatted = formatGeminiError(err);
      writeEvent('error', { error: formatted.message });
      res.end();
    } finally {
      clearInterval(progressTicker);
    }
  });

  // Mode A (Standard JSON): Single batch call with deduplication & multi-model failover
  app.post('/api/annotate/batch', async (req, res) => {
    try {
      getApiKey();
      const {
        lines,
        targetLanguage = 'English',
        trackTitle,
        artist,
        model = 'auto',
      } = req.body as {
        lines?: LrcLine[];
        targetLanguage?: string;
        trackTitle?: string;
        artist?: string;
        model?: string;
      };

      if (!Array.isArray(lines) || lines.length === 0) {
        res.status(400).json({ error: 'lines must be a non-empty array of LrcLine objects.' });
        return;
      }

      const { safeLines, uniqueLines } = deduplicateLrcLines(lines);
      const trackContext = [trackTitle, artist].filter(Boolean).join(' — ');
      const inputPrompt = `${trackContext ? `Song: ${trackContext}\n` : ''}Target Translation Language: ${targetLanguage}\n\nAnnotate all ${uniqueLines.length} unique lyric lines below in one batch:\n${JSON.stringify(uniqueLines)}`;

      const { data: interaction, usedModel } = await runWithModelFallback({
        preferredModel: model,
        execute: (spec) =>
          ai.interactions.create({
            model: spec.id,
            input: inputPrompt,
            system_instruction: buildBatchSystemInstruction(targetLanguage),
            generation_config: {
              thinking_level: spec.thinkingLevel,
            },
            response_format: {
              type: 'text',
              mime_type: 'application/json',
              schema: BATCH_ANNOTATION_SCHEMA,
            },
            store: false,
          }),
      });

      const rawText = interaction.output_text?.trim();
      if (!rawText) {
        res.status(502).json({ error: 'Empty structured response from Gemini.' });
        return;
      }

      const parsed = JSON.parse(rawText);
      res.json({
        ...mapAnnotationsBack(safeLines, uniqueLines, parsed),
        usedModel,
      });
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // Mode B: Annotate finalized live lyric line with previous 2 lines of context + multi-model failover
  app.post('/api/annotate/line', async (req, res) => {
    try {
      getApiKey();
      const {
        line,
        previousLines = [],
        targetLanguage = 'English',
        model = 'auto',
      } = req.body as {
        line?: string;
        previousLines?: string[];
        targetLanguage?: string;
        model?: string;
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

      const { data: interaction, usedModel } = await runWithModelFallback({
        preferredModel: model,
        execute: (spec) =>
          ai.interactions.create({
            model: spec.id,
            input: prompt,
            system_instruction: buildSingleLineSystemInstruction(targetLanguage),
            generation_config: {
              thinking_level: spec.thinkingLevel,
            },
            response_format: {
              type: 'text',
              mime_type: 'application/json',
              schema: SINGLE_LINE_ANNOTATION_SCHEMA,
            },
            store: false,
          }),
      });

      const rawText = interaction.output_text?.trim();
      if (!rawText) {
        res.status(502).json({ error: 'Empty annotation response from Gemini.' });
        return;
      }

      const parsed = JSON.parse(rawText);
      res.json({ ...parsed, usedModel });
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
