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
  LIVE_AUDIO_CHUNK_SCHEMA,
  LIVE_TRANSCRIPTION_MODEL,
  SINGLE_LINE_ANNOTATION_SCHEMA,
  TITLE_RESOLUTION_SCHEMA,
  TITLE_RESOLUTION_SYSTEM_INSTRUCTION,
  WORD_BREAKDOWN_SCHEMA,
  YOUTUBE_VIDEO_TRANSCRIPTION_SCHEMA,
  buildBatchSystemInstruction,
  buildLiveAudioChunkSystemInstruction,
  buildSingleLineSystemInstruction,
  buildWordBreakdownSystemInstruction,
  buildYouTubeVideoTranscriptionSystemInstruction,
  getModelChain,
  getYouTubeTranscriptionModelChain,
  parseMmSsTimestampToMs,
  type AnnotationModelSpec,
} from './src/shared/geminiSchemas.ts';
import { extractYouTubeVideoId } from './src/shared/lrcParser.ts';
import {
  extractNativeQueriesFromText,
  hasNativeAsianScript,
  isCustomArrangementOrMashup,
  isSubtitledForeignUpload,
  rankLrclibCandidates,
} from './src/shared/lrcMatcher.ts';
import {
  detectLyricsLanguageProfile,
  ensureReliablePronunciation,
  isCantoneseLanguageHint,
} from './src/shared/localPronunciation.ts';
import { searchSecondarySyncedProviders } from './src/shared/lyricsProviders.ts';
import { maskSecretText } from './src/shared/secretMask.ts';
import type { LrcLine, LrclibTrack } from './src/shared/types.ts';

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
  customChain?: AnnotationModelSpec[];
  onModelTry?: (spec: AnnotationModelSpec, isFailover: boolean) => void;
  execute: (spec: AnnotationModelSpec) => Promise<T>;
}): Promise<{ data: T; usedModel: string }> {
  const fullChain = params.customChain ?? getModelChain(params.preferredModel);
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

function sanitizeClientErrorMessage(raw: string): string {
  return maskSecretText(raw, [process.env.GEMINI_API_KEY], 320);
}

function sanitizeShortText(value: unknown, maxLen: number, fallback = ''): string {
  const cleaned = String(value ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim();
  if (!cleaned) return fallback;
  return cleaned.slice(0, maxLen);
}

function formatGeminiError(err: unknown): { status: number; message: string } {
  const rawMessage = sanitizeClientErrorMessage(err instanceof Error ? err.message : String(err));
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

const RESOLVED_TITLE_CACHE_MAX = 300;
const RESOLVED_TITLE_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const resolvedTitleCache = new Map<
  string,
  {
    originalTitle: string;
    originalArtist: string;
    searchQueries: string[];
    cachedAt: number;
  }
>();

function getCachedResolvedTitle(key: string) {
  const entry = resolvedTitleCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.cachedAt > RESOLVED_TITLE_CACHE_TTL_MS) {
    resolvedTitleCache.delete(key);
    return null;
  }
  // Refresh insertion order for LRU eviction
  resolvedTitleCache.delete(key);
  resolvedTitleCache.set(key, entry);
  return entry;
}

function setCachedResolvedTitle(
  key: string,
  value: { originalTitle: string; originalArtist: string; searchQueries: string[] }
) {
  if (resolvedTitleCache.size >= RESOLVED_TITLE_CACHE_MAX) {
    const oldestKey = resolvedTitleCache.keys().next().value;
    if (oldestKey !== undefined) {
      resolvedTitleCache.delete(oldestKey);
    }
  }
  resolvedTitleCache.set(key, { ...value, cachedAt: Date.now() });
}

interface RateBucket {
  count: number;
  resetAt: number;
}

function createRateLimiter(options: { windowMs: number; max: number }) {
  const buckets = new Map<string, RateBucket>();
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const now = Date.now();
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    let bucket = buckets.get(key);
    if (!bucket || now >= bucket.resetAt) {
      if (buckets.size > 2000) {
        for (const [k, b] of buckets.entries()) {
          if (now >= b.resetAt) buckets.delete(k);
        }
      }
      bucket = { count: 0, resetAt: now + options.windowMs };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    if (bucket.count > options.max) {
      const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: `Too many requests. Please wait ${retryAfterSec}s before trying again.`,
      });
      return;
    }
    next();
  };
}

/**
 * Extracts native-script (Chinese / Japanese / Korean) song title candidates from a YouTube video's
 * public description line (e.g. "[Vietsub + Pinyin] ... / 我借人间二两墨 - L (桃籽), 周林枫")
 * at zero API cost before falling back to Gemini title resolution.
 */
async function extractNativeQueriesFromYouTube(videoId: string): Promise<{
  queries: string[];
  originalTitle?: string;
  originalArtist?: string;
  nativePairs: Array<[string, string]>;
  descriptionText?: string;
  durationSec?: number;
}> {
  if (!videoId || !/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return { queries: [], nativePairs: [] };
  try {
    const res = await fetch(`https://www.youtube.com/watch?v=${videoId}`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return { queries: [], nativePairs: [] };
    const html = await res.text();

    let durationSec: number | undefined;
    const lenMatch = html.match(/"lengthSeconds":"(\d+)"/);
    if (lenMatch) {
      const parsedLen = Number(lenMatch[1]);
      if (Number.isFinite(parsedLen) && parsedLen > 0) durationSec = parsedLen;
    }

    const descMatch = html.match(/"attributedDescription":\{"content":"((?:[^"\\]|\\.)*)"/);
    if (!descMatch) return { queries: [], nativePairs: [], durationSec };
    const fullDesc = JSON.parse(`"${descMatch[1]}"`) as string;
    const extracted = extractNativeQueriesFromText(fullDesc);

    return {
      ...extracted,
      descriptionText: fullDesc.slice(0, 800),
      durationSec,
    };
  } catch {
    return { queries: [], nativePairs: [] };
  }
}

async function resolveLocalizedTitleWithGemini(rawTitle: string): Promise<{
  originalTitle: string;
  originalArtist: string;
  searchQueries: string[];
} | null> {
  const key = rawTitle.trim().toLowerCase().slice(0, 300);
  const cached = getCachedResolvedTitle(key);
  if (cached) {
    return cached;
  }
  if (!process.env.GEMINI_API_KEY?.trim()) return null;
  try {
    const { data: interaction } = await runWithModelFallback({
      preferredModel: 'auto',
      execute: (spec) =>
        ai.interactions.create({
          model: spec.id,
          input: `Identify the original song title, artist, and best LRCLIB search queries for this video title:\n${rawTitle.slice(0, 500)}`,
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
    setCachedResolvedTitle(key, parsed);
    return parsed;
  } catch {
    return null;
  }
}

async function queryLrclibSearch(q: string): Promise<LrclibTrack[]> {
  const trimmed = sanitizeShortText(q, 220);
  if (!trimmed) return [];
  try {
    const searchRes = await fetch(
      `https://lrclib.net/api/search?${new URLSearchParams({ q: trimmed }).toString()}`,
      {
        headers: { 'User-Agent': LRCLIB_USER_AGENT },
        signal: AbortSignal.timeout(8000),
      }
    );
    if (!searchRes.ok) return [];
    const list = (await searchRes.json()) as LrclibTrack[];
    if (!Array.isArray(list)) return [];
    return list.filter((c) => Boolean(c.syncedLyrics || c.plainLyrics));
  } catch {
    return [];
  }
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });
  app.use(express.json({ limit: '2mb' }));

  const lookupLimiter = createRateLimiter({ windowMs: 60_000, max: 120 });
  const aiLimiter = createRateLimiter({ windowMs: 60_000, max: 60 });
  const serverStartedAt = Date.now();
  let requestSeq = 0;

  // Lightweight structured request logging for /api/* routes
  app.use('/api', (req, res, next) => {
    const reqId = `req-${++requestSeq}`;
    const started = Date.now();
    res.setHeader('X-Request-Id', reqId);
    res.on('finish', () => {
      if (req.path === '/health') return;
      const entry = {
        ts: new Date().toISOString(),
        reqId,
        method: req.method,
        path: `/api${req.path}`,
        status: res.statusCode,
        durationMs: Date.now() - started,
      };
      if (res.statusCode >= 500) {
        console.error(JSON.stringify(entry));
      } else {
        console.info(JSON.stringify(entry));
      }
    });
    next();
  });

  app.use(['/api/youtube/oembed', '/api/lrclib'], lookupLimiter);
  app.use(['/api/annotate', '/api/lookup', '/api/live', '/api/youtube/transcribe-stream'], aiLimiter);

  // Health check
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      hasApiKey: Boolean(process.env.GEMINI_API_KEY?.trim()),
      uptimeSec: Math.round((Date.now() - serverStartedAt) / 1000),
      titleCacheSize: resolvedTitleCache.size,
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
        `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`,
        { signal: AbortSignal.timeout(7000) }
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
        error: sanitizeClientErrorMessage(
          err instanceof Error ? err.message : 'Failed to fetch YouTube metadata.'
        ),
      });
    }
  });

  // LRCLIB precise lookup (/api/get) with /api/search + YouTube description + duration & native-script ranking
  app.get('/api/lrclib/lookup', async (req, res) => {
    const trackName = sanitizeShortText(req.query.track_name, 200);
    const artistName = sanitizeShortText(req.query.artist_name, 200);
    let durationSec = req.query.duration ? Number(req.query.duration) : undefined;
    if (durationSec !== undefined && (!Number.isFinite(durationSec) || durationSec <= 0 || durationSec > 86400)) {
      durationSec = undefined;
    }
    const queryFallback = sanitizeShortText(req.query.q, 240);
    const rawTitle = sanitizeShortText(req.query.raw_title, 280) || queryFallback || trackName;
    const videoId = sanitizeShortText(req.query.video_id, 32);
    const lrclibOnly = req.query.lrclib_only === '1' || req.query.lrclib_only === 'true';

    if (!trackName && !queryFallback) {
      res.status(400).json({ error: 'Provide track_name or q query parameter.' });
      return;
    }

    try {
      const allCandidates: LrclibTrack[] = [];
      const nativeTitles: string[] = [];
      const nativeArtists: string[] = [];
      const nativePairs: Array<[string, string]> = [];
      const secondaryQueries: string[] = [];
      const trace: string[] = [];
      let descriptionText = '';
      let resolvedMeta: {
        originalTitle: string;
        originalArtist: string;
        matchedQuery: string;
      } | null = null;

      // 1. Extract native cues + real video lengthSeconds from YouTube page at zero quota
      if (videoId) {
        const ytNative = await extractNativeQueriesFromYouTube(videoId);
        if (ytNative.descriptionText) descriptionText = ytNative.descriptionText;
        if (!durationSec && ytNative.durationSec) durationSec = ytNative.durationSec;
        if (ytNative.originalTitle) nativeTitles.push(ytNative.originalTitle);
        if (ytNative.originalArtist) nativeArtists.push(ytNative.originalArtist);
        nativePairs.push(...ytNative.nativePairs);
        secondaryQueries.push(...ytNative.queries);
        if (ytNative.queries.length > 0) {
          trace.push(`YT page cues: ${ytNative.queries.slice(0, 3).join(' | ')}`);
        }

        for (const q of ytNative.queries.slice(0, 4)) {
          const found = await queryLrclibSearch(q);
          if (found.length > 0) {
            allCandidates.push(...found);
            if (!resolvedMeta && found.some((t) => t.syncedLyrics && hasNativeAsianScript(t.syncedLyrics))) {
              resolvedMeta = {
                originalTitle: ytNative.originalTitle || found[0].trackName,
                originalArtist: ytNative.originalArtist || found[0].artistName,
                matchedQuery: q,
              };
            }
            const nativeSyncedCount = allCandidates.filter(
              (t) => t.syncedLyrics && hasNativeAsianScript(t.syncedLyrics)
            ).length;
            if (nativeSyncedCount >= 4) break;
          }
        }
      }

      // Also extract native cues directly from rawTitle if present
      const titleExtracted = extractNativeQueriesFromText(rawTitle);
      if (titleExtracted.originalTitle) nativeTitles.push(titleExtracted.originalTitle);
      if (titleExtracted.originalArtist) nativeArtists.push(titleExtracted.originalArtist);
      nativePairs.push(...titleExtracted.nativePairs);
      secondaryQueries.push(...titleExtracted.queries);
      if (titleExtracted.originalTitle) {
        trace.push(
          `Title parsed: "${titleExtracted.originalTitle}"${titleExtracted.originalArtist ? ` — ${titleExtracted.originalArtist}` : ''}`
        );
      }
      for (const q of titleExtracted.queries.slice(0, 3)) {
        const found = await queryLrclibSearch(q);
        allCandidates.push(...found);
      }

      const preferNative = isSubtitledForeignUpload(rawTitle, descriptionText);

      // 2. Try exact /api/get when trackName + artistName exist (for non-subtitled uploads or if native list is empty)
      if (trackName && artistName && (!preferNative || allCandidates.length === 0)) {
        const getParams = new URLSearchParams({
          track_name: trackName,
          artist_name: artistName,
        });
        if (durationSec && Number.isFinite(durationSec) && durationSec > 0) {
          getParams.set('duration', String(Math.round(durationSec)));
        }

        try {
          const getRes = await fetch(`https://lrclib.net/api/get?${getParams.toString()}`, {
            headers: { 'User-Agent': LRCLIB_USER_AGENT },
            signal: AbortSignal.timeout(8000),
          });
          if (getRes.ok) {
            const item = (await getRes.json()) as LrclibTrack;
            if (item && (item.syncedLyrics || item.plainLyrics)) {
              allCandidates.push(item);
            }
          }
        } catch {
          // Continue to search fallback if /api/get times out
        }
      }

      // 3. Check whether LRCLIB already returned a duration-matched, title-matched synced LRC
      const normForTitleMatch = (s: string) =>
        s
          .replace(/\s*[\(（\[【].*?[\)）\]】]\s*/g, '')
          .toLowerCase()
          .replace(/[^\p{L}\p{N}]+/gu, '');
      const getExpectedTitles = () =>
        Array.from(
          new Set(
            nativeTitles
              .map(normForTitleMatch)
              .filter((s) => s.length >= 2 || (s.length === 1 && hasNativeAsianScript(s)))
          )
        );
      const hasNativeSyncedYet = () => {
        const expectedTitleCandidates = getExpectedTitles();
        return allCandidates.some((t) => {
          if (!t.syncedLyrics) return false;
          if (preferNative && !hasNativeAsianScript(t.syncedLyrics)) return false;
          if (durationSec && t.duration && Math.abs(t.duration - durationSec) > 12) return false;
          if (expectedTitleCandidates.length > 0) {
            const candTrack = normForTitleMatch(t.trackName || '');
            const matchesTitle = expectedTitleCandidates.some(
              (exp) =>
                candTrack === exp ||
                (exp.length >= 2 && candTrack.includes(exp)) ||
                (exp.length >= 2 &&
                  candTrack.length >= Math.max(2, Math.ceil(exp.length * 0.5)) &&
                  exp.includes(candTrack))
            );
            if (!matchesTitle) return false;
          }
          return true;
        });
      };

      if (!preferNative || !hasNativeSyncedYet()) {
        const initialQuery = queryFallback || [artistName, trackName].filter(Boolean).join(' ');
        if (initialQuery) {
          const found = await queryLrclibSearch(initialQuery);
          allCandidates.push(...found);
          secondaryQueries.push(initialQuery);
        }
        // If combined "artist + title" missed (common for covers like "Viên Đá Nhỏ - Tịch Dương Cover"),
        // also query LRCLIB by song title alone before escalating to regional CJK providers or Gemini.
        if (
          trackName &&
          trackName.length >= 2 &&
          trackName.toLowerCase() !== initialQuery.toLowerCase() &&
          !hasNativeSyncedYet()
        ) {
          const titleOnlyFound = await queryLrclibSearch(trackName);
          allCandidates.push(...titleOnlyFound);
          secondaryQueries.push(trackName);
        }
        // Handle "Song Title - Artist" ordering where cleanVideoTitle placed song title in artistName
        if (
          artistName &&
          artistName.length >= 2 &&
          artistName.toLowerCase() !== initialQuery.toLowerCase() &&
          allCandidates.length === 0
        ) {
          const altFound = await queryLrclibSearch(artistName);
          allCandidates.push(...altFound);
        }
      }

      // 4. Multi-source synced LRC fallback (Kugou + NetEase Cloud Music over HTTPS)
      //    Only query CJK-centric providers when the video expects Asian script OR LRCLIB found zero results.
      if (
        !lrclibOnly &&
        !hasNativeSyncedYet() &&
        (preferNative || nativeTitles.length > 0 || allCandidates.length === 0) &&
        (nativeTitles.length > 0 || secondaryQueries.length > 0)
      ) {
        const combinedTitleArtist =
          nativeTitles[0] && nativeArtists[0] ? `${nativeTitles[0]} ${nativeArtists[0]}` : '';
        const prioritized = Array.from(
          new Set(
            [
              combinedTitleArtist,
              ...nativeTitles.filter((t) => t.length >= 2),
              ...secondaryQueries.filter((q) => q.length <= 42),
              ...secondaryQueries.filter((q) => q.length > 42),
            ].filter(Boolean)
          )
        );
        trace.push(`LRCLIB had no exact synced match — querying Kugou + NetEase (${prioritized[0] || ''})`);
        const secondaryHits = await searchSecondarySyncedProviders(prioritized, durationSec);
        if (secondaryHits.length > 0) {
          allCandidates.push(...secondaryHits);
          trace.push(`Kugou/NetEase returned ${secondaryHits.length} synced track(s)`);
          if (!resolvedMeta && nativeTitles[0]) {
            resolvedMeta = {
              originalTitle: nativeTitles[0],
              originalArtist: nativeArtists[0] || secondaryHits[0].artistName,
              matchedQuery: prioritized[0] || nativeTitles[0],
            };
          }
        }
      }

      const customCheck = isCustomArrangementOrMashup(rawTitle, descriptionText);
      if (customCheck.isCustom && customCheck.reason) {
        trace.push(customCheck.reason);
      }

      // 5. Smart Gemini native-title resolution fallback when still lacking synced native lyrics
      //    (skip if video is a custom AI cover/mashup — direct AI video transcription will handle it!)
      const needsGeminiResolve =
        !customCheck.isCustom &&
        rawTitle &&
        (allCandidates.length === 0 || (preferNative && !hasNativeSyncedYet()));

      if (needsGeminiResolve) {
        const resolved = await resolveLocalizedTitleWithGemini(
          descriptionText ? `${rawTitle}\n\n${descriptionText.slice(0, 360)}` : rawTitle
        );
        if (resolved) {
          if (resolved.originalTitle) nativeTitles.push(resolved.originalTitle);
          if (resolved.originalArtist) nativeArtists.push(resolved.originalArtist);
          trace.push(`Gemini resolved native title: ${resolved.originalTitle} — ${resolved.originalArtist}`);
          const titlePlusArtist = `${resolved.originalTitle} ${resolved.originalArtist}`.trim();
          const queries = Array.from(
            new Set([
              titlePlusArtist,
              resolved.originalTitle.length >= 2 ? resolved.originalTitle : '',
              ...resolved.searchQueries,
            ])
          ).filter(Boolean);

          for (const q of queries.slice(0, 3)) {
            const [lrcFound, secFound] = await Promise.all([
              queryLrclibSearch(q),
              lrclibOnly
                ? Promise.resolve<LrclibTrack[]>([])
                : searchSecondarySyncedProviders([q], durationSec),
            ]);
            allCandidates.push(...lrcFound, ...secFound);
            if (hasNativeSyncedYet()) {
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

      const ranked = rankLrclibCandidates(allCandidates, {
        rawTitle,
        expectedTitle: trackName || undefined,
        descriptionText,
        durationSec,
        nativeTitles,
        nativeArtists,
        nativePairs,
        preferNativeScript: preferNative,
      });

      const effectiveMatch = customCheck.isCustom ? null : ranked.match;
      const recommendAiVideo = Boolean(videoId && (customCheck.isCustom || !effectiveMatch));

      if (effectiveMatch) {
        trace.push(
          `Selected [${(effectiveMatch.provider || 'lrclib').toUpperCase()}] ${effectiveMatch.trackName} — ${effectiveMatch.artistName} (${effectiveMatch.isSynced ? 'synced' : 'plain'})`
        );
      } else if (recommendAiVideo) {
        trace.push('Auto-routing to Gemini multimodal YouTube video transcription');
      }

      res.json({
        match: effectiveMatch,
        candidates: ranked.candidates.slice(0, 18),
        resolvedMeta,
        noNativeSyncedReason: customCheck.isCustom ? customCheck.reason : ranked.noNativeSyncedReason,
        recommendAiVideo,
        customArrangementReason: customCheck.reason,
        trace,
      });
    } catch (err) {
      res.status(502).json({
        error: sanitizeClientErrorMessage(
          err instanceof Error ? err.message : 'Failed to reach lyrics providers.'
        ),
      });
    }
  });

  // Broad multi-provider manual search endpoint (LRCLIB + optional Kugou + NetEase)
  app.get('/api/lrclib/search', async (req, res) => {
    const q = sanitizeShortText(req.query.q, 220);
    const durationSec = req.query.duration ? Number(req.query.duration) : undefined;
    const lrclibOnly = req.query.lrclib_only === '1' || req.query.lrclib_only === 'true';
    if (!q) {
      res.status(400).json({ error: 'Search query q is required.' });
      return;
    }

    try {
      const validDuration =
        durationSec && Number.isFinite(durationSec) && durationSec > 0 && durationSec <= 86400
          ? durationSec
          : undefined;
      const [lrclibList, secondaryList] = await Promise.all([
        queryLrclibSearch(q),
        lrclibOnly
          ? Promise.resolve<LrclibTrack[]>([])
          : searchSecondarySyncedProviders([q], validDuration),
      ]);
      const ranked = rankLrclibCandidates([...lrclibList, ...secondaryList], {
        rawTitle: q,
        durationSec: validDuration,
        preferNativeScript: false,
      });
      res.json({ results: ranked.candidates.slice(0, 18) });
    } catch (err) {
      res.status(502).json({
        error: sanitizeClientErrorMessage(
          err instanceof Error ? err.message : 'Failed to search lyrics providers.'
        ),
      });
    }
  });

  // Helper: deduplicate repeated chorus lines before sending to Gemini, then map back to all timestamps
  function deduplicateLrcLines(lines: LrcLine[]) {
    const safeLines = lines.slice(0, 220).map((l) => ({
      startTimeMs: Math.max(0, Math.round(Number(l?.startTimeMs) || 0)),
      original: sanitizeShortText(l?.original, 400),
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

    const langProfile = detectLyricsLanguageProfile(safeLines, {
      detectedLanguage: parsed.detectedLanguage,
      pronunciationSystem: parsed.pronunciationSystem,
    });
    const cantoneseTrack =
      langProfile === 'zh-cantonese' ||
      isCantoneseLanguageHint(parsed.detectedLanguage, parsed.pronunciationSystem);
    const mandarinChineseTrack = !cantoneseTrack && langProfile === 'zh-mandarin';

    return {
      detectedLanguage: mandarinChineseTrack
        ? 'Mandarin Chinese'
        : parsed.detectedLanguage || 'Auto-detected',
      pronunciationSystem: mandarinChineseTrack
        ? 'Tone-marked Pinyin'
        : parsed.pronunciationSystem || 'Romanization',
      lines: safeLines.map((src) => {
        const hit = byOriginal.get(src.original);
        return {
          startTimeMs: src.startTimeMs,
          original: src.original,
          pronunciation: ensureReliablePronunciation(src.original, hit?.pronunciation, undefined, {
            detectedLanguage: parsed.detectedLanguage,
            pronunciationSystem: parsed.pronunciationSystem,
          }),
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
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const {
        lines,
        targetLanguage: rawTargetLanguage = 'English',
        trackTitle: rawTrackTitle,
        artist: rawArtist,
        model: rawModel = 'auto',
      } = body as {
        lines?: LrcLine[];
        targetLanguage?: string;
        trackTitle?: string;
        artist?: string;
        model?: string;
      };
      const targetLanguage = sanitizeShortText(rawTargetLanguage, 40, 'English');
      const trackTitle = sanitizeShortText(rawTrackTitle, 200);
      const artist = sanitizeShortText(rawArtist, 200);
      const model = sanitizeShortText(rawModel, 80, 'auto');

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
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const {
        lines,
        targetLanguage: rawTargetLanguage = 'English',
        trackTitle: rawTrackTitle,
        artist: rawArtist,
        model: rawModel = 'auto',
      } = body as {
        lines?: LrcLine[];
        targetLanguage?: string;
        trackTitle?: string;
        artist?: string;
        model?: string;
      };
      const targetLanguage = sanitizeShortText(rawTargetLanguage, 40, 'English');
      const trackTitle = sanitizeShortText(rawTrackTitle, 200);
      const artist = sanitizeShortText(rawArtist, 200);
      const model = sanitizeShortText(rawModel, 80, 'auto');

      if (!Array.isArray(lines) || lines.length === 0) {
        res.status(400).json({ error: 'lines must be a non-empty array of LrcLine objects.' });
        return;
      }

      const { safeLines, uniqueLines } = deduplicateLrcLines(lines);
      if (uniqueLines.length === 0) {
        res.status(400).json({ error: 'No non-empty lyric lines were provided.' });
        return;
      }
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
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const {
        line,
        previousLines = [],
        targetLanguage: rawTargetLanguage = 'English',
        model: rawModel = 'auto',
      } = body as {
        line?: string;
        previousLines?: string[];
        targetLanguage?: string;
        model?: string;
      };

      const cleanedLine = sanitizeShortText(line, 500);
      const targetLanguage = sanitizeShortText(rawTargetLanguage, 40, 'English');
      const model = sanitizeShortText(rawModel, 80, 'auto');
      if (!cleanedLine) {
        res.status(400).json({ error: 'line text is required.' });
        return;
      }

      const contextLines = Array.isArray(previousLines)
        ? previousLines.slice(-2).map((l) => sanitizeShortText(l, 400)).filter(Boolean)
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
      const safePronunciation = ensureReliablePronunciation(
        cleanedLine,
        parsed.pronunciation,
        undefined,
        {
          detectedLanguage: parsed.detectedLanguage,
          pronunciationSystem: parsed.pronunciationSystem,
        }
      );
      res.json({ ...parsed, pronunciation: safePronunciation, usedModel });
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // Interactive click-any-word breakdown endpoint
  app.post('/api/lookup/word', async (req, res) => {
    try {
      getApiKey();
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const {
        word,
        line: rawLine = '',
        targetLanguage: rawTargetLanguage = 'English',
        trackTitle: rawTrackTitle = '',
        model: rawModel = 'auto',
      } = body as {
        word?: string;
        line?: string;
        targetLanguage?: string;
        trackTitle?: string;
        model?: string;
      };

      const cleanedWord = sanitizeShortText(word, 120);
      const line = sanitizeShortText(rawLine, 500);
      const targetLanguage = sanitizeShortText(rawTargetLanguage, 40, 'English');
      const trackTitle = sanitizeShortText(rawTrackTitle, 200);
      const model = sanitizeShortText(rawModel, 80, 'auto');
      if (!cleanedWord) {
        res.status(400).json({ error: 'word is required.' });
        return;
      }

      const prompt = [
        trackTitle ? `Song: ${trackTitle}` : '',
        line ? `Full Lyric Line: ${line}` : '',
        `Clicked Word/Character: ${cleanedWord}`,
        `Target Explanation Language: ${targetLanguage}`,
      ]
        .filter(Boolean)
        .join('\n');

      const { data: interaction, usedModel } = await runWithModelFallback({
        preferredModel: model,
        execute: (spec) =>
          ai.interactions.create({
            model: spec.id,
            input: prompt,
            system_instruction: buildWordBreakdownSystemInstruction(targetLanguage),
            generation_config: {
              thinking_level: spec.thinkingLevel,
            },
            response_format: {
              type: 'text',
              mime_type: 'application/json',
              schema: WORD_BREAKDOWN_SCHEMA,
            },
            store: false,
          }),
      });

      const rawText = interaction.output_text?.trim();
      if (!rawText) {
        res.status(502).json({ error: 'Empty word lookup response from Gemini.' });
        return;
      }
      const parsed = JSON.parse(rawText);
      const reading = ensureReliablePronunciation(cleanedWord, parsed.reading || '');
      res.json({ ...parsed, reading, usedModel });
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // Mode B (Upgraded): Multimodal rolling 5.5s WAV vocal transcription + pronunciation + translation in ONE atomic call
  app.post('/api/live/transcribe-chunk', async (req, res) => {
    const started = Date.now();
    try {
      getApiKey();
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const {
        audioBase64,
        targetLanguage: rawTargetLanguage = 'English',
        previousLines = [],
        durationSec: rawDurationSec = 5.5,
        model: rawModel = 'auto',
      } = body as {
        audioBase64?: string;
        targetLanguage?: string;
        trackTitle?: string;
        previousLines?: string[];
        durationSec?: number;
        model?: string;
      };

      const targetLanguage = sanitizeShortText(rawTargetLanguage, 40, 'English');
      const model = sanitizeShortText(rawModel, 80, 'auto');
      const durationSec = Math.max(1, Math.min(20, Number(rawDurationSec) || 5.5));
      const cleanedBase64 = String(audioBase64 ?? '').trim();
      if (
        !cleanedBase64 ||
        cleanedBase64.length < 100 ||
        cleanedBase64.length > 1_800_000 ||
        !/^[A-Za-z0-9+/=\s]+$/.test(cleanedBase64)
      ) {
        res.status(400).json({ error: 'Valid audioBase64 WAV payload is required.' });
        return;
      }

      const prevContext = Array.isArray(previousLines)
        ? previousLines.slice(-4).map((l) => sanitizeShortText(l, 400)).filter(Boolean)
        : [];

      const textPrompt = [
        `Audio clip duration: ${Number(durationSec || 5.5).toFixed(1)} seconds`,
        prevContext.length > 0
          ? `Recently captured lines (do NOT repeat these; continue only if new singing is audible):\n${prevContext.map((l, i) => `${i + 1}. ${l}`).join('\n')}`
          : 'No prior lines captured yet.',
        `Target translation language: ${targetLanguage}`,
        'Listen strictly to the attached audio clip. If there is no audible human singing voice (silence or instruments only), return {"detectedLanguage":"None","pronunciationSystem":"None","lines":[]}. Otherwise transcribe every audible sung phrase with offsetSec, native original script, pronunciation, and full translation.',
      ]
        .filter(Boolean)
        .join('\n');

      const { data: interaction, usedModel } = await runWithModelFallback({
        preferredModel: model,
        execute: (spec) =>
          ai.interactions.create({
            model: spec.id,
            input: [
              { type: 'text', text: textPrompt },
              {
                type: 'audio',
                mime_type: 'audio/wav',
                data: cleanedBase64,
              },
            ],
            system_instruction: buildLiveAudioChunkSystemInstruction(targetLanguage),
            generation_config: {
              thinking_level: spec.thinkingLevel,
            },
            response_format: {
              type: 'text',
              mime_type: 'application/json',
              schema: LIVE_AUDIO_CHUNK_SCHEMA,
            },
            store: false,
          }),
      });

      const rawText = interaction.output_text?.trim();
      if (!rawText) {
        res.json({
          detectedLanguage: 'Auto',
          pronunciationSystem: 'Auto',
          lines: [],
          usedModel,
          latencyMs: Date.now() - started,
        });
        return;
      }

      const parsed = JSON.parse(rawText) as {
        detectedLanguage?: string;
        pronunciationSystem?: string;
        lines?: Array<{
          offsetSec?: number;
          original?: string;
          pronunciation?: string;
          translation?: string;
        }>;
      };

      const safeLines = (Array.isArray(parsed.lines) ? parsed.lines : [])
        .map((item) => {
          const original = String(item.original ?? '').trim();
          const pronunciation = ensureReliablePronunciation(
            original,
            String(item.pronunciation ?? '').trim()
          );
          const translation = String(item.translation ?? '').trim();
          const offsetSec = Math.max(
            0,
            Math.min(Number(durationSec || 5.5), Number(item.offsetSec ?? 0) || 0)
          );
          return { offsetSec, original, pronunciation, translation };
        })
        .filter((item) => item.original.length >= 2);

      res.json({
        detectedLanguage: parsed.detectedLanguage || 'Auto-detect',
        pronunciationSystem: parsed.pronunciationSystem || 'Auto',
        lines: safeLines,
        usedModel,
        latencyMs: Date.now() - started,
      });
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // Mode A Stage 3 (SSE): Direct Gemini Multimodal YouTube Video Transcription + Pronunciation + Translation
  // Automatically solves songs missing from LRC databases as well as AI covers, choir arrangements, and bilingual mashups.
  app.post('/api/youtube/transcribe-stream', async (req, res) => {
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
    let activeModelId = 'gemini-helium';

    const progressTicker = setInterval(() => {
      if (!clientClosed && !res.writableEnded) {
        const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
        writeEvent('progress', {
          stage: 'transcribing',
          model: activeModelId,
          elapsedSec,
        });
      }
    }, 2000);

    try {
      getApiKey();
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const {
        videoId: rawVideoId,
        targetLanguage: rawTargetLanguage = 'English',
        trackTitle: rawTrackTitle = '',
        model: rawModel = 'auto',
      } = body as {
        videoId?: string;
        targetLanguage?: string;
        trackTitle?: string;
        model?: string;
      };

      const targetLanguage = sanitizeShortText(rawTargetLanguage, 40, 'English');
      const trackTitle = sanitizeShortText(rawTrackTitle, 200);
      const model = sanitizeShortText(rawModel, 80, 'auto');
      const cleanedId = extractYouTubeVideoId(sanitizeShortText(rawVideoId, 200));
      if (!cleanedId) {
        writeEvent('error', { error: 'Valid YouTube video ID or URL is required.' });
        res.end();
        return;
      }

      const canonicalUrl = `https://www.youtube.com/watch?v=${cleanedId}`;
      const prompt = [
        trackTitle ? `Video Title: ${trackTitle}` : '',
        `Target Translation Language: ${targetLanguage}`,
        'Listen closely to the singing vocals across the ENTIRE video (and read any burned-in lyrics if shown to verify exact characters/spelling).',
        'Return every distinct sung lyric line from start to finish in strict chronological MM:SS timestamp order, preserving the exact sung language on each line, accurate pronunciation (Jyutping with tone numbers for Cantonese, tone-marked Pinyin for Mandarin, Hepburn Romaji for Japanese, Revised Romanization for Korean, empty string for Latin-script languages), and natural translation into the target language.',
        'If the video has NO human singing vocals (purely instrumental / BGM), set isInstrumental: true and lines: [].',
      ]
        .filter(Boolean)
        .join('\n');

      const { data: interaction, usedModel } = await runWithModelFallback({
        preferredModel: model,
        customChain: getYouTubeTranscriptionModelChain(model),
        onModelTry: (spec, isFailover) => {
          activeModelId = spec.id;
          writeEvent('progress', {
            stage: isFailover ? 'failover' : 'transcribing',
            model: spec.id,
            elapsedSec: Math.round((Date.now() - startedAt) / 1000),
          });
        },
        execute: (spec) =>
          ai.interactions.create({
            model: spec.id,
            input: [
              { type: 'video', uri: canonicalUrl },
              { type: 'text', text: prompt },
            ],
            system_instruction: buildYouTubeVideoTranscriptionSystemInstruction(targetLanguage),
            generation_config: {
              thinking_level: spec.thinkingLevel,
            },
            response_format: {
              type: 'text',
              mime_type: 'application/json',
              schema: YOUTUBE_VIDEO_TRANSCRIPTION_SCHEMA,
            },
            store: false,
          }),
      });

      if (clientClosed) return;

      const rawText = interaction.output_text?.trim();
      if (!rawText) {
        writeEvent('error', { error: 'Empty video transcription response from Gemini.' });
        res.end();
        return;
      }

      const parsed = JSON.parse(rawText) as {
        isInstrumental?: boolean;
        detectedLanguage?: string;
        pronunciationSystem?: string;
        durationSec?: number;
        lines?: Array<{
          timestamp?: string;
          original?: string;
          pronunciation?: string;
          translation?: string;
        }>;
      };

      const detectedLanguage = parsed.detectedLanguage || 'Auto-detected';
      const pronunciationSystem = parsed.pronunciationSystem || 'Auto';

      const normalizedLines = (Array.isArray(parsed.lines) ? parsed.lines : [])
        .map((item) => {
          const original = String(item.original ?? '').trim();
          const startTimeMs = parseMmSsTimestampToMs(item.timestamp);
          const pronunciation = ensureReliablePronunciation(
            original,
            String(item.pronunciation ?? '').trim(),
            undefined,
            { detectedLanguage, pronunciationSystem }
          );
          const translation = String(item.translation ?? '').trim();
          return { startTimeMs, original, pronunciation, translation };
        })
        .filter((item) => item.original.length >= 1)
        .sort((a, b) => a.startTimeMs - b.startTimeMs);

      const isInstrumental = Boolean(parsed.isInstrumental) || normalizedLines.length === 0;

      writeEvent('complete', {
        isInstrumental,
        detectedLanguage: isInstrumental ? 'Instrumental' : detectedLanguage,
        pronunciationSystem: isInstrumental ? 'None' : pronunciationSystem,
        durationSec:
          typeof parsed.durationSec === 'number' && parsed.durationSec > 0
            ? Math.round(parsed.durationSec)
            : undefined,
        usedModel,
        lines: normalizedLines,
      });
      res.end();
    } catch (err) {
      const formatted = formatGeminiError(err);
      writeEvent('error', { error: formatted.message });
      res.end();
    } finally {
      clearInterval(progressTicker);
    }
  });

  // HTTP server + WebSocket bridge for Mode B Live Audio Transcription
  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });

  function isAllowedWebSocketOrigin(request: http.IncomingMessage): boolean {
    const originHeader = request.headers.origin;
    if (!originHeader) return true;
    try {
      const originHost = new URL(originHeader).host.toLowerCase();
      const allowedHosts = new Set<string>();
      const rawHost = request.headers.host;
      if (rawHost) allowedHosts.add(rawHost.toLowerCase());
      const forwardedHost = request.headers['x-forwarded-host'];
      if (typeof forwardedHost === 'string') {
        forwardedHost
          .split(',')
          .map((h) => h.trim().toLowerCase())
          .filter(Boolean)
          .forEach((h) => allowedHosts.add(h));
      }
      return allowedHosts.has(originHost);
    } catch {
      return false;
    }
  }

  server.on('upgrade', (request, socket, head) => {
    const reqUrl = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`);
    if (reqUrl.pathname === '/ws/transcribe-live') {
      if (!isAllowedWebSocketOrigin(request)) {
        socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
      return;
    }
    if (process.env.NODE_ENV === 'production') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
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
              const msg = sanitizeClientErrorMessage(
                event instanceof Error
                  ? event.message
                  : typeof event === 'object' && event !== null && 'message' in event
                    ? String((event as { message: unknown }).message)
                    : 'Gemini Live WebSocket error'
              );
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
        if (
          msg.type === 'audio' &&
          typeof msg.data === 'string' &&
          msg.data.length > 0 &&
          msg.data.length <= 200_000
        ) {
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
