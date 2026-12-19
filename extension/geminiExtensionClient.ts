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
import {
  extractNativeQueriesFromText,
  hasNativeAsianScript,
  isSubtitledForeignUpload,
  rankLrclibCandidates,
} from '../src/shared/lrcMatcher.ts';
import {
  ensureReliablePronunciation,
  isChineseLyrics,
} from '../src/shared/localPronunciation.ts';
import type {
  BatchAnnotationResponse,
  LrcLine,
  LrclibTrack,
  SingleLineAnnotationResponse,
} from '../src/shared/types.ts';

const LRCLIB_USER_AGENT = 'LyricLens Chrome Extension v1.1 (https://lrclib.net)';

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
  const trimmed = q.trim();
  if (!trimmed) return [];
  const res = await fetch(
    `https://lrclib.net/api/search?${new URLSearchParams({ q: trimmed }).toString()}`,
    { headers: { 'User-Agent': LRCLIB_USER_AGENT } }
  );
  if (!res.ok) return [];
  const list = (await res.json()) as LrclibTrack[];
  if (!Array.isArray(list)) return [];
  return list.filter((t) => Boolean(t.syncedLyrics || t.plainLyrics));
}

export async function searchLrclibManualInExtension(params: {
  query: string;
  duration?: number;
}): Promise<LrclibTrack[]> {
  const raw = await searchLrclibQuery(params.query);
  const ranked = rankLrclibCandidates(raw, {
    rawTitle: params.query,
    durationSec: params.duration,
    preferNativeScript: false,
  });
  return ranked.candidates.slice(0, 15);
}

export async function fetchLrclibInExtension(params: {
  trackName?: string;
  artistName?: string;
  duration?: number;
  query?: string;
  rawTitle?: string;
  descriptionText?: string;
  apiKey?: string;
}): Promise<{
  match: LrclibTrack | null;
  candidates: LrclibTrack[];
  resolvedMeta?: { originalTitle: string; originalArtist: string; matchedQuery: string } | null;
  noNativeSyncedReason?: string;
}> {
  const rawTitle = params.rawTitle || params.query || params.trackName || '';
  const descriptionText = params.descriptionText || '';
  const preferNative = isSubtitledForeignUpload(rawTitle, descriptionText);
  const allCandidates: LrclibTrack[] = [];
  const nativeTitles: string[] = [];
  let resolvedMeta: { originalTitle: string; originalArtist: string; matchedQuery: string } | null =
    null;

  // 1. Extract native CJK/Kana/Hangul queries from YouTube title + DOM description FIRST (zero quota!)
  const combinedSource = [rawTitle, descriptionText].filter(Boolean).join('\n');
  const extracted = extractNativeQueriesFromText(combinedSource);
  if (extracted.originalTitle) {
    nativeTitles.push(extracted.originalTitle);
  }

  for (const nativeQ of extracted.queries.slice(0, 4)) {
    const found = await searchLrclibQuery(nativeQ);
    if (found.length > 0) {
      allCandidates.push(...found);
      if (!resolvedMeta && found.some((t) => t.syncedLyrics && hasNativeAsianScript(t.syncedLyrics))) {
        resolvedMeta = {
          originalTitle: extracted.originalTitle || found[0].trackName,
          originalArtist: extracted.originalArtist || found[0].artistName,
          matchedQuery: nativeQ,
        };
      }
      // Stop querying once we have multiple native synced hits to compare by duration
      const nativeSyncedCount = allCandidates.filter(
        (t) => t.syncedLyrics && hasNativeAsianScript(t.syncedLyrics)
      ).length;
      if (nativeSyncedCount >= 4) break;
    }
  }

  // 2. Try exact /api/get when trackName + artistName exist (especially when not a subtitled upload, or if native search was empty)
  if (params.trackName && params.artistName && (!preferNative || allCandidates.length === 0)) {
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
        allCandidates.push(item);
      }
    }
  }

  // 3. Fallback search with the standard cleaned query if we don't have a strong native synced candidate yet
  const hasNativeSyncedYet = allCandidates.some(
    (t) => t.syncedLyrics && hasNativeAsianScript(t.syncedLyrics)
  );
  const baseQuery =
    params.query || [params.artistName, params.trackName].filter(Boolean).join(' ').trim();
  if (baseQuery && (!preferNative || !hasNativeSyncedYet)) {
    const found = await searchLrclibQuery(baseQuery);
    allCandidates.push(...found);
  }

  // 4. Smart Gemini native-title resolution fallback:
  //    Trigger if zero matches OR if this is a subtitled foreign upload (e.g. Vietsub/Engsub)
  //    that still has NO native-script synced lyrics yet!
  const needsGeminiTitleResolution =
    params.apiKey &&
    rawTitle &&
    (allCandidates.length === 0 ||
      (preferNative &&
        !allCandidates.some((t) => t.syncedLyrics && hasNativeAsianScript(t.syncedLyrics))));

  if (needsGeminiTitleResolution) {
    try {
      const ai = new GoogleGenAI({ apiKey: params.apiKey! });
      const contextSnippet = descriptionText
        ? `${rawTitle}\n\nVideo description excerpt:\n${descriptionText.slice(0, 400)}`
        : rawTitle;
      const { data: interaction } = await runExtensionModelFallback('auto', (spec) =>
        ai.interactions.create({
          model: spec.id,
          input: `Identify the original native-language song title, artist, and best LRCLIB search queries for:\n${contextSnippet}`,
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
        if (resolved.originalTitle) {
          nativeTitles.push(resolved.originalTitle);
        }
        const queries = Array.from(
          new Set([
            ...resolved.searchQueries,
            resolved.originalTitle,
            `${resolved.originalTitle} ${resolved.originalArtist}`.trim(),
          ])
        ).filter(Boolean);

        for (const candidateQuery of queries.slice(0, 4)) {
          const found = await searchLrclibQuery(candidateQuery);
          if (found.length > 0) {
            allCandidates.push(...found);
            if (found.some((t) => t.syncedLyrics && hasNativeAsianScript(t.syncedLyrics))) {
              resolvedMeta = {
                originalTitle: resolved.originalTitle,
                originalArtist: resolved.originalArtist,
                matchedQuery: candidateQuery,
              };
              break;
            }
          }
        }
      }
    } catch {
      // Fall through gracefully
    }
  }

  const ranked = rankLrclibCandidates(allCandidates, {
    rawTitle,
    descriptionText,
    durationSec: params.duration,
    nativeTitles,
    preferNativeScript: preferNative,
  });

  return {
    match: ranked.match,
    candidates: ranked.candidates.slice(0, 15),
    resolvedMeta,
    noNativeSyncedReason: ranked.noNativeSyncedReason,
  };
}

/**
 * Mode A batch annotation executed in the extension service worker using the user's
 * chrome.storage.local Gemini API key with deduplication, multi-model auto-failover,
 * and guaranteed Chinese tone-marked Pinyin safeguard.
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

  // Deduplicate repeated chorus lines for faster structured output
  const uniqueMap = new Map<string, { startTimeMs: number; original: string }>();
  for (const item of safeLines) {
    if (item.original && !uniqueMap.has(item.original)) {
      uniqueMap.set(item.original, item);
    }
  }
  const uniqueLines = Array.from(uniqueMap.values());

  const trackHeader = [params.trackTitle, params.artist].filter(Boolean).join(' — ');
  const prompt = `${trackHeader ? `Song: ${trackHeader}\n` : ''}Target Translation Language: ${params.targetLanguage}\n\nAnnotate all ${uniqueLines.length} unique timestamped lyric lines:\n${JSON.stringify(uniqueLines)}`;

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
  for (const m of parsed.lines ?? []) {
    if (m.original && !byOriginal.has(m.original)) {
      byOriginal.set(m.original, {
        pronunciation: m.pronunciation ?? '',
        translation: m.translation ?? '',
      });
    }
  }

  const chineseTrack = isChineseLyrics(safeLines);

  return {
    detectedLanguage: chineseTrack
      ? 'Mandarin Chinese'
      : parsed.detectedLanguage || 'Auto-detected',
    pronunciationSystem: chineseTrack
      ? 'Tone-marked Pinyin'
      : parsed.pronunciationSystem || 'Romanization',
    usedModel,
    lines: safeLines.map((src) => {
      const hit = byOriginal.get(src.original);
      return {
        startTimeMs: src.startTimeMs,
        original: src.original,
        pronunciation: ensureReliablePronunciation(src.original, hit?.pronunciation),
        translation: hit?.translation ?? '',
      };
    }),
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
  const parsed = JSON.parse(text) as SingleLineAnnotationResponse;
  return {
    ...parsed,
    pronunciation: ensureReliablePronunciation(params.line, parsed.pronunciation),
    usedModel,
  };
}
