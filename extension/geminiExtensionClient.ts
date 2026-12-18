import { GoogleGenAI } from '@google/genai';
import {
  ANNOTATION_MODEL,
  BATCH_ANNOTATION_SCHEMA,
  SINGLE_LINE_ANNOTATION_SCHEMA,
  buildBatchSystemInstruction,
  buildSingleLineSystemInstruction,
} from '../src/shared/geminiSchemas.ts';
import type {
  BatchAnnotationResponse,
  LrcLine,
  LrclibTrack,
  SingleLineAnnotationResponse,
} from '../src/shared/types.ts';

const LRCLIB_USER_AGENT = 'LyricLens Chrome Extension v1.0 (https://lrclib.net)';

export async function fetchLrclibInExtension(params: {
  trackName?: string;
  artistName?: string;
  duration?: number;
  query?: string;
}): Promise<{ match: LrclibTrack | null; candidates: LrclibTrack[] }> {
  if (params.trackName && params.artistName) {
    const qs = new URLSearchParams({
      track_name: params.trackName,
      artist_name: params.artistName,
    });
    if (params.duration && params.duration > 0) {
      qs.set('duration', String(Math.round(params.duration)));
    }
    const getRes = await fetch(`https://lrclib.net/api/get?${qs.toString()}`, {
      headers: { 'User-Agent': LRCLIB_USER_AGENT },
    });
    if (getRes.ok) {
      const item = (await getRes.json()) as LrclibTrack;
      if (item && (item.syncedLyrics || item.plainLyrics)) {
        return { match: item, candidates: [item] };
      }
    }
  }

  const q =
    params.query ||
    [params.artistName, params.trackName].filter(Boolean).join(' ').trim();
  if (!q) {
    return { match: null, candidates: [] };
  }

  const searchRes = await fetch(
    `https://lrclib.net/api/search?${new URLSearchParams({ q }).toString()}`,
    { headers: { 'User-Agent': LRCLIB_USER_AGENT } }
  );
  if (!searchRes.ok) {
    throw new Error(`LRCLIB search failed (${searchRes.status})`);
  }

  const list = (await searchRes.json()) as LrclibTrack[];
  const sorted = [
    ...list.filter((t) => Boolean(t.syncedLyrics)),
    ...list.filter((t) => !t.syncedLyrics && Boolean(t.plainLyrics)),
  ];
  return {
    match: sorted[0] ?? null,
    candidates: sorted.slice(0, 10),
  };
}

/**
 * Mode A batch annotation executed in the extension service worker using the user's
 * chrome.storage.local Gemini API key via @google/genai Interactions API (gemini-4-hydrogen).
 */
export async function annotateBatchInExtension(params: {
  apiKey: string;
  lines: LrcLine[];
  targetLanguage: string;
  trackTitle?: string;
  artist?: string;
}): Promise<BatchAnnotationResponse> {
  const ai = new GoogleGenAI({ apiKey: params.apiKey });

  const safeLines = params.lines.slice(0, 220).map((l) => ({
    startTimeMs: Math.max(0, Math.round(l.startTimeMs)),
    original: l.original.trim(),
  }));

  const trackHeader = [params.trackTitle, params.artist].filter(Boolean).join(' — ');
  const prompt = `${trackHeader ? `Song: ${trackHeader}\n` : ''}Target Translation Language: ${params.targetLanguage}\n\nAnnotate all ${safeLines.length} timestamped lyric lines:\n${JSON.stringify(safeLines)}`;

  const interaction = await ai.interactions.create({
    model: ANNOTATION_MODEL,
    input: prompt,
    system_instruction: buildBatchSystemInstruction(params.targetLanguage),
    generation_config: { thinking_level: 'low' },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: BATCH_ANNOTATION_SCHEMA,
    },
    store: false,
  });

  const text = interaction.output_text?.trim();
  if (!text) {
    throw new Error('Empty structured output from gemini-4-hydrogen.');
  }

  const parsed = JSON.parse(text) as BatchAnnotationResponse;
  return {
    detectedLanguage: parsed.detectedLanguage || 'Auto-detected',
    pronunciationSystem: parsed.pronunciationSystem || 'Romanization',
    lines: safeLines.map((src, idx) => ({
      startTimeMs: src.startTimeMs,
      original: src.original,
      pronunciation: parsed.lines?.[idx]?.pronunciation ?? '',
      translation: parsed.lines?.[idx]?.translation ?? '',
    })),
  };
}

/**
 * Mode B single-line annotation with previous 2 lines of context via gemini-4-hydrogen.
 */
export async function annotateSingleLineInExtension(params: {
  apiKey: string;
  line: string;
  previousLines: string[];
  targetLanguage: string;
}): Promise<SingleLineAnnotationResponse> {
  const ai = new GoogleGenAI({ apiKey: params.apiKey });
  const context = params.previousLines.slice(-2).filter(Boolean);

  const prompt = [
    context.length > 0
      ? `Previous lines for context:\n${context.map((l, i) => `${i + 1}. ${l}`).join('\n')}`
      : 'Previous lines for context: (start of song)',
    `\nTarget Translation Language: ${params.targetLanguage}`,
    `Newly finalized line:\n${params.line}`,
  ].join('\n');

  const interaction = await ai.interactions.create({
    model: ANNOTATION_MODEL,
    input: prompt,
    system_instruction: buildSingleLineSystemInstruction(params.targetLanguage),
    generation_config: { thinking_level: 'low' },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: SINGLE_LINE_ANNOTATION_SCHEMA,
    },
    store: false,
  });

  const text = interaction.output_text?.trim();
  if (!text) {
    throw new Error('Empty line annotation from gemini-4-hydrogen.');
  }
  return JSON.parse(text) as SingleLineAnnotationResponse;
}
