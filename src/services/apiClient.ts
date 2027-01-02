import type {
  BatchAnnotationResponse,
  LrcLine,
  LrclibTrack,
  SingleLineAnnotationResponse,
  YouTubeTranscriptionResponse,
} from '../shared/types.ts';

export interface YouTubeOembedMeta {
  videoId: string;
  canonicalUrl: string;
  title: string;
  authorName: string;
  thumbnailUrl: string;
}

async function readJsonSafe<T = Record<string, unknown>>(
  res: Response,
  fallbackError: string
): Promise<T> {
  const text = await res.text();
  if (!text) {
    if (!res.ok) throw new Error(`${fallbackError} (${res.status})`);
    return {} as T;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`${fallbackError} (server returned HTTP ${res.status})`);
  }
  if (!res.ok) {
    const errMsg =
      parsed && typeof parsed === 'object' && 'error' in parsed && typeof (parsed as { error?: unknown }).error === 'string'
        ? (parsed as { error: string }).error
        : `${fallbackError} (${res.status})`;
    throw new Error(errMsg);
  }
  return parsed as T;
}

export async function fetchYouTubeOembed(urlOrId: string): Promise<YouTubeOembedMeta> {
  const qs = new URLSearchParams({ url: urlOrId });
  const res = await fetch(`/api/youtube/oembed?${qs.toString()}`);
  return readJsonSafe<YouTubeOembedMeta>(res, 'Failed to load YouTube video');
}

export async function lookupLrclibTrack(params: {
  trackName?: string;
  artistName?: string;
  duration?: number;
  query?: string;
  rawTitle?: string;
  videoId?: string;
  lrclibOnly?: boolean;
}): Promise<{
  match: LrclibTrack | null;
  candidates: LrclibTrack[];
  resolvedMeta?: { originalTitle: string; originalArtist: string; matchedQuery: string } | null;
  noNativeSyncedReason?: string;
  recommendAiVideo?: boolean;
  customArrangementReason?: string;
  trace?: string[];
}> {
  const qs = new URLSearchParams();
  if (params.trackName) qs.set('track_name', params.trackName);
  if (params.artistName) qs.set('artist_name', params.artistName);
  if (params.duration) qs.set('duration', String(Math.round(params.duration)));
  if (params.query) qs.set('q', params.query);
  if (params.rawTitle) qs.set('raw_title', params.rawTitle);
  if (params.videoId) qs.set('video_id', params.videoId);
  qs.set('lrclib_only', params.lrclibOnly === false ? '0' : '1');

  const res = await fetch(`/api/lrclib/lookup?${qs.toString()}`);
  return readJsonSafe(res, 'LRCLIB lookup failed');
}

export async function searchLrclib(
  query: string,
  duration?: number,
  lrclibOnly?: boolean
): Promise<LrclibTrack[]> {
  const qs = new URLSearchParams({ q: query });
  if (duration && duration > 0) qs.set('duration', String(Math.round(duration)));
  qs.set('lrclib_only', lrclibOnly === false ? '0' : '1');
  const res = await fetch(`/api/lrclib/search?${qs.toString()}`);
  const data = await readJsonSafe<{ results?: LrclibTrack[] }>(res, 'LRCLIB search failed');
  return data.results ?? [];
}

export async function annotateLyricsBatch(params: {
  lines: LrcLine[];
  targetLanguage: string;
  trackTitle?: string;
  artist?: string;
  model?: string;
  signal?: AbortSignal;
}): Promise<BatchAnnotationResponse> {
  const { signal, ...body } = params;
  const res = await fetch('/api/annotate/batch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  return readJsonSafe<BatchAnnotationResponse>(res, 'Batch annotation failed');
}

export async function annotateLyricsBatchStream(params: {
  lines: LrcLine[];
  targetLanguage: string;
  trackTitle?: string;
  artist?: string;
  model?: string;
  signal?: AbortSignal;
  onProgress?: (info: {
    stage: string;
    model?: string;
    elapsedSec?: number;
    uniqueLines?: number;
    totalLines?: number;
    chars?: number;
  }) => void;
}): Promise<BatchAnnotationResponse> {
  const { signal, onProgress, ...body } = params;
  const res = await fetch('/api/annotate/batch-stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok || !res.body) {
    throw new Error(`Batch stream failed (${res.status})`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finalResult: BatchAnnotationResponse | null = null;
  let streamError: string | null = null;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const blocks = buffer.split('\n\n');
    buffer = blocks.pop() ?? '';

    for (const block of blocks) {
      const trimmed = block.trim();
      if (!trimmed || trimmed.startsWith(':')) continue;

      let eventName = 'message';
      const dataLines: string[] = [];
      for (const line of trimmed.split('\n')) {
        if (line.startsWith('event:')) {
          eventName = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trim());
        }
      }

      const rawData = dataLines.join('\n');
      if (!rawData) continue;
      const parsed = JSON.parse(rawData);

      if (eventName === 'progress') {
        onProgress?.(parsed);
      } else if (eventName === 'complete') {
        finalResult = parsed as BatchAnnotationResponse;
      } else if (eventName === 'error') {
        streamError = parsed.error || 'Gemini annotation failed.';
      }
    }
  }

  if (streamError) {
    throw new Error(streamError);
  }
  if (!finalResult) {
    throw new Error('Annotation stream ended before receiving results.');
  }
  return finalResult;
}

export async function annotateSingleLiveLine(params: {
  line: string;
  previousLines: string[];
  targetLanguage: string;
  model?: string;
}): Promise<SingleLineAnnotationResponse> {
  const res = await fetch('/api/annotate/line', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  return readJsonSafe<SingleLineAnnotationResponse>(res, 'Line annotation failed');
}

export async function lookupWordBreakdown(params: {
  word: string;
  line: string;
  targetLanguage: string;
  trackTitle?: string;
  model?: string;
}): Promise<{
  word: string;
  reading: string;
  partOfSpeech: string;
  literalMeaning: string;
  contextualMeaning: string;
  grammarNote?: string;
  usedModel?: string;
}> {
  const res = await fetch('/api/lookup/word', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  return readJsonSafe(res, 'Word lookup failed');
}

export async function transcribeLiveAudioChunk(params: {
  audioBase64: string;
  targetLanguage: string;
  trackTitle?: string;
  previousLines?: string[];
  durationSec?: number;
  model?: string;
}): Promise<{
  detectedLanguage: string;
  pronunciationSystem: string;
  lines: Array<{
    offsetSec: number;
    original: string;
    pronunciation: string;
    translation: string;
  }>;
  usedModel?: string;
  latencyMs?: number;
}> {
  const res = await fetch('/api/live/transcribe-chunk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  return readJsonSafe(res, 'Live audio transcription failed');
}

export async function transcribeYouTubeVideoStream(params: {
  videoId: string;
  targetLanguage: string;
  trackTitle?: string;
  model?: string;
  signal?: AbortSignal;
  onProgress?: (info: { stage: string; model?: string; elapsedSec?: number }) => void;
}): Promise<YouTubeTranscriptionResponse> {
  const { signal, onProgress, ...body } = params;
  const res = await fetch('/api/youtube/transcribe-stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });

  if (!res.ok || !res.body) {
    throw new Error(`YouTube video transcription failed (${res.status})`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finalResult: YouTubeTranscriptionResponse | null = null;
  let streamError: string | null = null;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const blocks = buffer.split('\n\n');
    buffer = blocks.pop() ?? '';

    for (const block of blocks) {
      const trimmed = block.trim();
      if (!trimmed || trimmed.startsWith(':')) continue;

      let eventName = 'message';
      const dataLines: string[] = [];
      for (const line of trimmed.split('\n')) {
        if (line.startsWith('event:')) {
          eventName = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trim());
        }
      }

      const rawData = dataLines.join('\n');
      if (!rawData) continue;
      const parsed = JSON.parse(rawData);

      if (eventName === 'progress') {
        onProgress?.(parsed);
      } else if (eventName === 'complete') {
        finalResult = parsed as YouTubeTranscriptionResponse;
      } else if (eventName === 'error') {
        streamError = parsed.error || 'Gemini YouTube transcription failed.';
      }
    }
  }

  if (streamError) {
    throw new Error(streamError);
  }
  if (!finalResult) {
    throw new Error('YouTube transcription stream ended before receiving results.');
  }
  return finalResult;
}
