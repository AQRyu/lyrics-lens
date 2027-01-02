import { GoogleGenAI } from '@google/genai';
import {
  BATCH_ANNOTATION_SCHEMA,
  LIVE_AUDIO_CHUNK_SCHEMA,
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
} from '../src/shared/geminiSchemas.ts';
import {
  extractNativeQueriesFromText,
  hasNativeAsianScript,
  isCustomArrangementOrMashup,
  isSubtitledForeignUpload,
  rankLrclibCandidates,
} from '../src/shared/lrcMatcher.ts';
import {
  detectLyricsLanguageProfile,
  ensureReliablePronunciation,
  isCantoneseLanguageHint,
} from '../src/shared/localPronunciation.ts';
import { extractYouTubeVideoId } from '../src/shared/lrcParser.ts';
import { searchSecondarySyncedProviders } from '../src/shared/lyricsProviders.ts';
import type {
  BatchAnnotationResponse,
  LrcLine,
  LrclibTrack,
  SingleLineAnnotationResponse,
  WordBreakdown,
  YouTubeTranscriptionResponse,
} from '../src/shared/types.ts';

const LRCLIB_USER_AGENT = 'LyricLens Chrome Extension v1.2 (https://lrclib.net)';
const extensionModelCooldownUntil = new Map<string, number>();

function parseGeminiJson<T>(raw: string): T {
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  return JSON.parse(cleaned) as T;
}

export async function testExtensionApiKey(apiKey: string): Promise<{ model: string }> {
  const cleaned = apiKey.trim();
  if (!cleaned) {
    throw new Error('Enter a valid Gemini API key.');
  }
  const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', {
    credentials: 'omit',
    headers: { 'x-goog-api-key': cleaned },
    signal: AbortSignal.timeout(6000),
  });
  if (res.status === 400 || res.status === 401 || res.status === 403) {
    throw new Error('Gemini API key was rejected. Double-check the key in Google AI Studio.');
  }
  if (!res.ok) {
    throw new Error(`Gemini API returned HTTP ${res.status}. Try again shortly.`);
  }
  return { model: 'Gemini API ready' };
}

async function runExtensionModelFallback<T>(
  preferredModel: string | undefined,
  execute: (spec: AnnotationModelSpec) => Promise<T>,
  customChain?: AnnotationModelSpec[]
): Promise<{ data: T; usedModel: string }> {
  const fullChain = customChain ?? getModelChain(preferredModel);
  const now = Date.now();
  const ready = fullChain.filter((m) => (extensionModelCooldownUntil.get(m.id) ?? 0) <= now);
  const cooling = fullChain.filter((m) => (extensionModelCooldownUntil.get(m.id) ?? 0) > now);
  const chain =
    !preferredModel || preferredModel === 'auto'
      ? ready.length > 0
        ? [...ready, ...cooling]
        : fullChain
      : [
          fullChain[0],
          ...ready.filter((m) => m.id !== fullChain[0].id),
          ...cooling.filter((m) => m.id !== fullChain[0].id),
        ];

  let lastErr: unknown;
  for (let i = 0; i < chain.length; i++) {
    const spec = chain[i];
    try {
      const data = await execute(spec);
      extensionModelCooldownUntil.delete(spec.id);
      return { data, usedModel: spec.id };
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('API_KEY_INVALID') || msg.includes('PERMISSION_DENIED')) {
        throw err;
      }
      if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED') || msg.includes('Rate limit')) {
        const cooldownMs = msg.includes('per day') ? 30 * 60 * 1000 : 2 * 60 * 1000;
        extensionModelCooldownUntil.set(spec.id, Date.now() + cooldownMs);
      }
      if (i === chain.length - 1) throw err;
    }
  }
  throw lastErr;
}

async function searchLrclibQuery(q: string): Promise<LrclibTrack[]> {
  const trimmed = q.trim().slice(0, 220);
  if (!trimmed) return [];
  try {
    const res = await fetch(
      `https://lrclib.net/api/search?${new URLSearchParams({ q: trimmed }).toString()}`,
      {
        credentials: 'omit',
        headers: { 'User-Agent': LRCLIB_USER_AGENT },
        signal: AbortSignal.timeout(8000),
      }
    );
    if (!res.ok) return [];
    const list = (await res.json()) as LrclibTrack[];
    if (!Array.isArray(list)) return [];
    return list.filter((t) => Boolean(t.syncedLyrics || t.plainLyrics));
  } catch {
    return [];
  }
}

export async function searchLrclibManualInExtension(params: {
  query: string;
  duration?: number;
  lrclibOnly?: boolean;
}): Promise<LrclibTrack[]> {
  const lrclibOnly = params.lrclibOnly ?? true;
  const [lrclibList, secondaryList] = await Promise.all([
    searchLrclibQuery(params.query),
    lrclibOnly
      ? Promise.resolve<LrclibTrack[]>([])
      : searchSecondarySyncedProviders([params.query], params.duration),
  ]);
  const ranked = rankLrclibCandidates([...lrclibList, ...secondaryList], {
    rawTitle: params.query,
    durationSec: params.duration,
    preferNativeScript: false,
  });
  return ranked.candidates.slice(0, 18);
}

export async function fetchLrclibInExtension(params: {
  trackName?: string;
  artistName?: string;
  duration?: number;
  query?: string;
  rawTitle?: string;
  descriptionText?: string;
  videoId?: string;
  apiKey?: string;
  lrclibOnly?: boolean;
}): Promise<{
  match: LrclibTrack | null;
  candidates: LrclibTrack[];
  resolvedMeta?: { originalTitle: string; originalArtist: string; matchedQuery: string } | null;
  noNativeSyncedReason?: string;
  recommendAiVideo?: boolean;
  customArrangementReason?: string;
  trace: string[];
}> {
  const lrclibOnly = params.lrclibOnly ?? true;
  const rawTitle = params.rawTitle || params.query || params.trackName || '';
  const descriptionText = params.descriptionText || '';
  const preferNative = isSubtitledForeignUpload(rawTitle, descriptionText);
  const allCandidates: LrclibTrack[] = [];
  const nativeTitles: string[] = [];
  const nativeArtists: string[] = [];
  const nativePairs: Array<[string, string]> = [];
  const secondaryQueries: string[] = [];
  const trace: string[] = [];
  let resolvedMeta: { originalTitle: string; originalArtist: string; matchedQuery: string } | null =
    null;

  // 1. Extract native CJK/Kana/Hangul queries from title (and description only for subtitled/native uploads)
  const combinedSource = preferNative
    ? [rawTitle, descriptionText].filter(Boolean).join('\n')
    : rawTitle;
  const extracted = extractNativeQueriesFromText(combinedSource);
  if (extracted.originalTitle) nativeTitles.push(extracted.originalTitle);
  if (extracted.originalArtist) nativeArtists.push(extracted.originalArtist);
  nativePairs.push(...extracted.nativePairs);
  secondaryQueries.push(...extracted.queries);
  if (extracted.originalTitle) {
    trace.push(
      `Parsed native title: "${extracted.originalTitle}"${extracted.originalArtist ? ` — ${extracted.originalArtist}` : ''}`
    );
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
      const nativeSyncedCount = allCandidates.filter(
        (t) => t.syncedLyrics && hasNativeAsianScript(t.syncedLyrics)
      ).length;
      if (nativeSyncedCount >= 4) break;
    }
  }

  // 2. Try exact /api/get when trackName + artistName exist (non-subtitled uploads or empty native list)
  if (params.trackName && params.artistName && (!preferNative || allCandidates.length === 0)) {
    const qs = new URLSearchParams({
      track_name: params.trackName,
      artist_name: params.artistName,
    });
    if (params.duration && params.duration > 0) {
      qs.set('duration', String(Math.round(params.duration)));
    }
    try {
      const getRes = await fetch(`https://lrclib.net/api/get?${qs.toString()}`, {
        credentials: 'omit',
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
  const hasSyncedCloseMatch = () => {
    const expectedTitleCandidates = getExpectedTitles();
    return allCandidates.some((t) => {
      if (!t.syncedLyrics) return false;
      if (preferNative && !hasNativeAsianScript(t.syncedLyrics)) return false;
      if (params.duration && t.duration && Math.abs(t.duration - params.duration) > 12) return false;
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

  // 3. Fallback search with standard cleaned query + title-only search (handles covers like "Viên Đá Nhỏ - Tịch Dương Cover")
  const baseQuery =
    params.query || [params.artistName, params.trackName].filter(Boolean).join(' ').trim();
  if (baseQuery && (!preferNative || !hasSyncedCloseMatch())) {
    const found = await searchLrclibQuery(baseQuery);
    allCandidates.push(...found);
    secondaryQueries.push(baseQuery);
  }
  if (
    params.trackName &&
    params.trackName.length >= 2 &&
    params.trackName.toLowerCase() !== baseQuery.toLowerCase() &&
    (!preferNative || !hasSyncedCloseMatch()) &&
    !hasSyncedCloseMatch()
  ) {
    const titleOnlyFound = await searchLrclibQuery(params.trackName);
    allCandidates.push(...titleOnlyFound);
    secondaryQueries.push(params.trackName);
  }
  if (
    params.artistName &&
    params.artistName.length >= 2 &&
    params.artistName.toLowerCase() !== baseQuery.toLowerCase() &&
    allCandidates.length === 0
  ) {
    const altFound = await searchLrclibQuery(params.artistName);
    allCandidates.push(...altFound);
  }

  // 4. Optional opt-in regional synced LRC fallback (Kugou + NetEase Cloud Music over HTTPS)
  if (
    !lrclibOnly &&
    !hasSyncedCloseMatch() &&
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
    const secondaryHits = await searchSecondarySyncedProviders(prioritized, params.duration);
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
  const needsGeminiTitleResolution =
    !customCheck.isCustom &&
    params.apiKey &&
    rawTitle &&
    (allCandidates.length === 0 || (preferNative && !hasSyncedCloseMatch()));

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
        if (resolved.originalTitle) nativeTitles.push(resolved.originalTitle);
        if (resolved.originalArtist) nativeArtists.push(resolved.originalArtist);
        trace.push(`Gemini resolved title: ${resolved.originalTitle} — ${resolved.originalArtist}`);
        const titlePlusArtist = `${resolved.originalTitle} ${resolved.originalArtist}`.trim();
        const queries = Array.from(
          new Set([
            titlePlusArtist,
            resolved.originalTitle.length >= 2 ? resolved.originalTitle : '',
            ...resolved.searchQueries,
          ])
        ).filter(Boolean);

        for (const candidateQuery of queries.slice(0, 3)) {
          const [lrcFound, secFound] = await Promise.all([
            searchLrclibQuery(candidateQuery),
            lrclibOnly
              ? Promise.resolve<LrclibTrack[]>([])
              : searchSecondarySyncedProviders([candidateQuery], params.duration),
          ]);
          allCandidates.push(...lrcFound, ...secFound);
          if (hasSyncedCloseMatch()) {
            resolvedMeta = {
              originalTitle: resolved.originalTitle,
              originalArtist: resolved.originalArtist,
              matchedQuery: candidateQuery,
            };
            break;
          }
        }
      }
    } catch {
      // Fall through gracefully
    }
  }

  const ranked = rankLrclibCandidates(allCandidates, {
    rawTitle,
    expectedTitle: params.trackName || undefined,
    descriptionText,
    durationSec: params.duration,
    nativeTitles,
    nativeArtists,
    nativePairs,
    preferNativeScript: preferNative,
  });

  const effectiveMatch = customCheck.isCustom ? null : ranked.match;
  const recommendAiVideo = Boolean(params.videoId && (customCheck.isCustom || !effectiveMatch));

  if (effectiveMatch) {
    trace.push(
      `Picked [${(effectiveMatch.provider || 'lrclib').toUpperCase()}] ${effectiveMatch.trackName} — ${effectiveMatch.artistName} (${effectiveMatch.isSynced ? 'synced' : 'plain'})`
    );
  } else if (recommendAiVideo) {
    trace.push('Auto-routing to Gemini multimodal YouTube video transcription');
  }

  return {
    match: effectiveMatch,
    candidates: ranked.candidates.slice(0, 18),
    resolvedMeta,
    noNativeSyncedReason: customCheck.isCustom ? customCheck.reason : ranked.noNativeSyncedReason,
    recommendAiVideo,
    customArrangementReason: customCheck.reason,
    trace,
  };
}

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

  const parsed = parseGeminiJson<BatchAnnotationResponse>(text);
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

  const langProfile = detectLyricsLanguageProfile(safeLines, {
    title: params.trackTitle,
    artist: params.artist,
    detectedLanguage: parsed.detectedLanguage,
    pronunciationSystem: parsed.pronunciationSystem,
  });
  const cantoneseTrack =
    langProfile === 'zh-cantonese' ||
    isCantoneseLanguageHint(
      parsed.detectedLanguage,
      parsed.pronunciationSystem,
      params.trackTitle,
      params.artist
    );
  const mandarinChineseTrack = !cantoneseTrack && langProfile === 'zh-mandarin';

  return {
    detectedLanguage: mandarinChineseTrack
      ? 'Mandarin Chinese'
      : parsed.detectedLanguage || 'Auto-detected',
    pronunciationSystem: mandarinChineseTrack
      ? 'Tone-marked Pinyin'
      : parsed.pronunciationSystem || 'Romanization',
    usedModel,
    lines: safeLines.map((src) => {
      const hit = byOriginal.get(src.original);
      return {
        startTimeMs: src.startTimeMs,
        original: src.original,
        pronunciation: ensureReliablePronunciation(src.original, hit?.pronunciation, undefined, {
          detectedLanguage: parsed.detectedLanguage,
          pronunciationSystem: parsed.pronunciationSystem,
          title: params.trackTitle,
          artist: params.artist,
        }),
        translation: hit?.translation ?? '',
      };
    }),
  };
}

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
  const parsed = parseGeminiJson<SingleLineAnnotationResponse>(text);
  return {
    ...parsed,
    pronunciation: ensureReliablePronunciation(params.line, parsed.pronunciation),
    usedModel,
  };
}

export async function lookupWordBreakdownInExtension(params: {
  apiKey: string;
  word: string;
  line: string;
  targetLanguage: string;
  trackTitle?: string;
}): Promise<WordBreakdown> {
  const ai = new GoogleGenAI({ apiKey: params.apiKey });
  const prompt = [
    params.trackTitle ? `Song: ${params.trackTitle}` : '',
    params.line ? `Full Lyric Line: ${params.line}` : '',
    `Clicked Word/Character: ${params.word}`,
    `Target Explanation Language: ${params.targetLanguage}`,
  ]
    .filter(Boolean)
    .join('\n');

  const { data: interaction } = await runExtensionModelFallback('auto', (spec) =>
    ai.interactions.create({
      model: spec.id,
      input: prompt,
      system_instruction: buildWordBreakdownSystemInstruction(params.targetLanguage),
      generation_config: { thinking_level: spec.thinkingLevel },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: WORD_BREAKDOWN_SCHEMA,
      },
      store: false,
    })
  );

  const text = interaction.output_text?.trim();
  if (!text) {
    throw new Error('Empty word breakdown response from Gemini.');
  }
  const parsed = parseGeminiJson<WordBreakdown>(text);
  return {
    ...parsed,
    reading: ensureReliablePronunciation(params.word, parsed.reading),
  };
}

export async function transcribeLiveAudioChunkInExtension(params: {
  apiKey: string;
  audioBase64: string;
  targetLanguage: string;
  trackTitle?: string;
  previousLines?: string[];
  durationSec?: number;
}): Promise<{
  detectedLanguage: string;
  pronunciationSystem: string;
  lines: Array<{
    offsetSec: number;
    original: string;
    pronunciation: string;
    translation: string;
  }>;
  usedModel: string;
  latencyMs: number;
}> {
  const started = Date.now();
  const ai = new GoogleGenAI({ apiKey: params.apiKey });
  const prevContext = (params.previousLines ?? []).slice(-4).filter(Boolean);
  const dur = Number(params.durationSec || 5.5);

  const textPrompt = [
    `Audio clip duration: ${dur.toFixed(1)} seconds`,
    prevContext.length > 0
      ? `Recently captured lines (do NOT repeat these; continue only if new singing is audible):\n${prevContext.map((l, i) => `${i + 1}. ${l}`).join('\n')}`
      : 'No prior lines captured yet.',
    `Target translation language: ${params.targetLanguage}`,
    'Listen strictly to the attached audio clip. If there is no audible human singing voice (silence or instruments only), return {"detectedLanguage":"None","pronunciationSystem":"None","lines":[]}. Otherwise transcribe every audible sung phrase with offsetSec, native original script, pronunciation, and full translation.',
  ]
    .filter(Boolean)
    .join('\n');

  const { data: interaction, usedModel } = await runExtensionModelFallback('auto', (spec) =>
    ai.interactions.create({
      model: spec.id,
      input: [
        { type: 'text', text: textPrompt },
        {
          type: 'audio',
          mime_type: 'audio/wav',
          data: params.audioBase64,
        },
      ],
      system_instruction: buildLiveAudioChunkSystemInstruction(params.targetLanguage),
      generation_config: { thinking_level: spec.thinkingLevel },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: LIVE_AUDIO_CHUNK_SCHEMA,
      },
      store: false,
    })
  );

  const rawText = interaction.output_text?.trim();
  if (!rawText) {
    return {
      detectedLanguage: 'Auto',
      pronunciationSystem: 'Auto',
      lines: [],
      usedModel,
      latencyMs: Date.now() - started,
    };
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
      const offsetSec = Math.max(0, Math.min(dur, Number(item.offsetSec ?? 0) || 0));
      return { offsetSec, original, pronunciation, translation };
    })
    .filter((item) => item.original.length >= 2);

  return {
    detectedLanguage: parsed.detectedLanguage || 'Auto-detect',
    pronunciationSystem: parsed.pronunciationSystem || 'Auto',
    lines: safeLines,
    usedModel,
    latencyMs: Date.now() - started,
  };
}

export async function transcribeYouTubeVideoInExtension(params: {
  apiKey: string;
  videoId: string;
  targetLanguage: string;
  trackTitle?: string;
  model?: string;
}): Promise<YouTubeTranscriptionResponse> {
  const cleanedId = extractYouTubeVideoId(params.videoId);
  if (!cleanedId) {
    throw new Error('Valid YouTube video ID is required for AI video transcription.');
  }

  const ai = new GoogleGenAI({ apiKey: params.apiKey });
  const canonicalUrl = `https://www.youtube.com/watch?v=${cleanedId}`;
  const prompt = [
    params.trackTitle ? `Video Title: ${params.trackTitle}` : '',
    `Target Translation Language: ${params.targetLanguage}`,
    'Listen closely to the singing vocals across the ENTIRE video (and read any burned-in lyrics if shown to verify exact characters/spelling).',
    'Return every distinct sung lyric line from start to finish in strict chronological MM:SS timestamp order, preserving the exact sung language on each line, accurate pronunciation (Jyutping with tone numbers for Cantonese, tone-marked Pinyin for Mandarin, Hepburn Romaji for Japanese, Revised Romanization for Korean, empty string for Latin-script languages), and natural translation into the target language.',
    'If the video has NO human singing vocals (purely instrumental / BGM), set isInstrumental: true and lines: [].',
  ]
    .filter(Boolean)
    .join('\n');

  const { data: interaction, usedModel } = await runExtensionModelFallback(
    params.model,
    (spec) =>
      ai.interactions.create({
        model: spec.id,
        input: [
          { type: 'video', uri: canonicalUrl },
          { type: 'text', text: prompt },
        ],
        system_instruction: buildYouTubeVideoTranscriptionSystemInstruction(params.targetLanguage),
        generation_config: { thinking_level: spec.thinkingLevel },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: YOUTUBE_VIDEO_TRANSCRIPTION_SCHEMA,
        },
        store: false,
      }),
    getYouTubeTranscriptionModelChain(params.model)
  );

  const rawText = interaction.output_text?.trim();
  if (!rawText) {
    throw new Error(`Empty video transcription output from ${usedModel}.`);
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

  const lines = (Array.isArray(parsed.lines) ? parsed.lines : [])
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

  const isInstrumental = Boolean(parsed.isInstrumental) || lines.length === 0;

  return {
    isInstrumental,
    detectedLanguage: isInstrumental ? 'Instrumental' : detectedLanguage,
    pronunciationSystem: isInstrumental ? 'None' : pronunciationSystem,
    durationSec:
      typeof parsed.durationSec === 'number' && parsed.durationSec > 0
        ? Math.round(parsed.durationSec)
        : undefined,
    usedModel,
    lines,
  };
}
