import { GoogleGenAI } from '@google/genai';
import {
  BATCH_ANNOTATION_SCHEMA,
  SINGLE_LINE_ANNOTATION_SCHEMA,
  TITLE_RESOLUTION_SCHEMA,
  TITLE_RESOLUTION_SYSTEM_INSTRUCTION,
  buildBatchSystemInstruction,
  buildSingleLineSystemInstruction,
  getModelChain,
  type AnnotationModelSpec,
} from '../src/shared/geminiSchemas.ts';
import type {
  BatchAnnotationResponse,
  LrcLine,
  LrclibTrack,
  SingleLineAnnotationResponse,
} from '../src/shared/types.ts';

const LRCLIB_USER_AGENT = 'LyricLens Chrome Extension v1.0 (https://lrclib.net)';

async function runExtensionModelFallback<T>(
  preferredModel: string | undefined,
  execute: (spec: AnnotationModelSpec) => Promise<T>
): Promise<{ data: T; usedModel: string }> {
  const chain = getModelChain(preferredModel);
  let lastErr: unknown;
  for (let i = 0; i < chain.length; i++) {
    const spec = chain[i];
    try {
      const data = await execute(spec);
      return { data, usedModel: spec.id };
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('API_KEY_INVALID') || msg.includes('PERMISSION_DENIED')) {
        throw err;
      }
      if (i === chain.length - 1) throw err;
    }
  }
  throw lastErr;
}

async function searchLrclibQuery(q: string): Promise<LrclibTrack[]> {
  const res = await fetch(
    `https://lrclib.net/api/search?${new URLSearchParams({ q }).toString()}`,
    { headers: { 'User-Agent': LRCLIB_USER_AGENT } }
  );
  if (!res.ok) return [];
  const list = (await res.json()) as LrclibTrack[];
  if (!Array.isArray(list)) return [];
  return [
    ...list.filter((t) => Boolean(t.syncedLyrics)),
    ...list.filter((t) => !t.syncedLyrics && Boolean(t.plainLyrics)),
  ];
}

export async function fetchLrclibInExtension(params: {
  trackName?: string;
  artistName?: string;
  duration?: number;
  query?: string;
  rawTitle?: string;
  apiKey?: string;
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

  let sorted = await searchLrclibQuery(q);

  // Smart fallback: resolve translated/localized upload titles (e.g., Vietsub/Engsub) via multi-model Gemini failover
  if (sorted.length === 0 && params.apiKey && (params.rawTitle || q)) {
    try {
      const ai = new GoogleGenAI({ apiKey: params.apiKey });
      const { data: interaction } = await runExtensionModelFallback('auto', (spec) =>
        ai.interactions.create({
          model: spec.id,
          input: `Identify the original song title, artist, and best LRCLIB search queries for:\n${params.rawTitle || q}`,
          system_instruction: TITLE_RESOLUTION_SYSTEM_INSTRUCTION,
          generation_config: { thinking_level: spec.thinkingLevel },
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: TITLE_RESOLUTION_SCHEMA,
          },
          store: false,
        })
      );
      const text = interaction.output_text?.trim();
      if (text) {
        const resolved = JSON.parse(text) as {
          originalTitle: string;
          originalArtist: string;
          searchQueries: string[];
        };
        const queries = Array.from(
          new Set([...resolved.searchQueries, resolved.originalTitle])
        ).filter(Boolean);
        for (const candidateQuery of queries) {
          const found = await searchLrclibQuery(candidateQuery);
          if (found.length > 0) {
            sorted = found;
            break;
          }
        }
      }
    } catch {
      // Fall through gracefully
    }
  }

  return {
    match: sorted[0] ?? null,
    candidates: sorted.slice(0, 10),
  };
}

/**
 * Mode A batch annotation executed in the extension service worker using the user's
 * chrome.storage.local Gemini API key with multi-model auto-failover.
 */
export async function annotateBatchInExtension(params: {
  apiKey: string;
  lines: LrcLine[];
  targetLanguage: string;
  trackTitle?: string;
  artist?: string;
  model?: string;
}): Promise<BatchAnnotationResponse> {
  const ai = new GoogleGenAI({ apiKey: params.apiKey });

  const safeLines = params.lines.slice(0, 220).map((l) => ({
    startTimeMs: Math.max(0, Math.round(l.startTimeMs)),
    original: l.original.trim(),
  }));

  const trackHeader = [params.trackTitle, params.artist].filter(Boolean).join(' — ');
  const prompt = `${trackHeader ? `Song: ${trackHeader}\n` : ''}Target Translation Language: ${params.targetLanguage}\n\nAnnotate all ${safeLines.length} timestamped lyric lines:\n${JSON.stringify(safeLines)}`;

  const { data: interaction, usedModel } = await runExtensionModelFallback(params.model, (spec) =>
    ai.interactions.create({
      model: spec.id,
      input: prompt,
      system_instruction: buildBatchSystemInstruction(params.targetLanguage),
      generation_config: { thinking_level: spec.thinkingLevel },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: BATCH_ANNOTATION_SCHEMA,
      },
      store: false,
    })
  );

  const text = interaction.output_text?.trim();
  if (!text) {
    throw new Error(`Empty structured output from ${usedModel}.`);
  }

  const parsed = JSON.parse(text) as BatchAnnotationResponse;
  return {
    detectedLanguage: parsed.detectedLanguage || 'Auto-detected',
    pronunciationSystem: parsed.pronunciationSystem || 'Romanization',
    usedModel,
    lines: safeLines.map((src, idx) => ({
      startTimeMs: src.startTimeMs,
      original: src.original,
      pronunciation: parsed.lines?.[idx]?.pronunciation ?? '',
      translation: parsed.lines?.[idx]?.translation ?? '',
    })),
  };
}

/**
 * Mode B single-line annotation with previous 2 lines of context and multi-model auto-failover.
 */
export async function annotateSingleLineInExtension(params: {
  apiKey: string;
  line: string;
  previousLines: string[];
  targetLanguage: string;
  model?: string;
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

  const { data: interaction, usedModel } = await runExtensionModelFallback(params.model, (spec) =>
    ai.interactions.create({
      model: spec.id,
      input: prompt,
      system_instruction: buildSingleLineSystemInstruction(params.targetLanguage),
      generation_config: { thinking_level: spec.thinkingLevel },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: SINGLE_LINE_ANNOTATION_SCHEMA,
      },
      store: false,
    })
  );

  const text = interaction.output_text?.trim();
  if (!text) {
    throw new Error(`Empty line annotation from ${usedModel}.`);
  }
  return { ...(JSON.parse(text) as SingleLineAnnotationResponse), usedModel };
}
