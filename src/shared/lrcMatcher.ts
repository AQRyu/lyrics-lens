import type { AnnotatedTrack, LrclibTrack } from './types.ts';

const HANZI_REGEX = /[\u4E00-\u9FFF]/;
const KANA_REGEX = /[\u3040-\u30FF]/;
const HANGUL_REGEX = /[\uAC00-\uD7AF]/;
const NATIVE_ASIAN_SCRIPT_REGEX = /[\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]/;

const SUBTITLED_UPLOAD_REGEX =
  /\b(vietsub|engsub|thaisub|indosub|sub\s*viet|pinyin|romaji|romanized|romanization|nhạc\s*trung|nhạc\s*hoa|nhạc\s*nhật|nhạc\s*hàn|c-?pop|j-?pop|k-?pop|douyin|tiktok\s*china|ost\s*vietsub)\b/i;

const REMIX_VARIANT_REGEX =
  /\b(dj|remix|sped\s*up|nightcore|slowed|reverb|8d|mashup|instrumental|karaoke|ver\.?\s*cover|piano\s*ver|guitar\s*ver|lofi)\b/i;

const CREDIT_LINE_REGEX =
  /^(trình\s*bày|ca\s*sĩ|sáng\s*tác|lời\s*việt|vietsub|sub|translator|edit|timing|encode|作词|作曲|编曲|演唱|制作人|混音|母带|和声|吉他|录音|监制|词\s*[:：]|曲\s*[:：]|[-—–_·•\s]+$)/i;

/**
 * Returns true if text contains Chinese Hanzi, Japanese Kana, or Korean Hangul characters.
 */
export function hasNativeAsianScript(text: string): boolean {
  return NATIVE_ASIAN_SCRIPT_REGEX.test(text);
}

/**
 * Counts how many native Asian script characters exist in text.
 */
export function countNativeScriptChars(text: string): number {
  const matches = text.match(/[\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]/g);
  return matches ? matches.length : 0;
}

/**
 * Detects whether a YouTube video title/description represents a subtitled foreign-language
 * music upload (e.g., "[Vietsub + Pinyin] ...", "[Engsub] ...") or lists native CJK/JP/KR cues.
 */
export function isSubtitledForeignUpload(rawTitle: string, descriptionText = ''): boolean {
  if (SUBTITLED_UPLOAD_REGEX.test(rawTitle)) return true;
  if (hasNativeAsianScript(rawTitle)) return true;
  if (descriptionText && hasNativeAsianScript(descriptionText)) return true;
  return false;
}

/**
 * Extracts native-script (Chinese / Japanese / Korean) song title & artist query candidates
 * from a YouTube title or description text at zero API cost.
 */
export function extractNativeQueriesFromText(text: string): {
  queries: string[];
  originalTitle?: string;
  originalArtist?: string;
} {
  if (!text || !hasNativeAsianScript(text)) {
    return { queries: [] };
  }

  const lines = text.split(/\r?\n/).slice(0, 10);
  const nativeQueries: string[] = [];
  let originalTitle: string | undefined;
  let originalArtist: string | undefined;

  for (const rawLine of lines) {
    // Strip hashtags (#周林枫, #nhaccophong) so they don't pollute title extraction
    const lineWithoutTags = rawLine.replace(/#[^\s#]+/g, ' ').trim();
    if (!lineWithoutTags || !hasNativeAsianScript(lineWithoutTags)) continue;

    // Skip obvious channel/social/credit boilerplate lines unless they contain "Title - Artist"
    if (/^(subscribe|facebook|instagram|tiktok|fanpage|link|email|contact|copyright|©)/i.test(lineWithoutTags)) {
      continue;
    }

    const segments = lineWithoutTags
      .split(/[\/|｜]/)
      .map((s) => s.trim())
      .filter(Boolean);

    for (const seg of segments) {
      if (!hasNativeAsianScript(seg)) continue;

      // Extract bracketed native title like 《我借人间二两墨》 or 「夜に駆ける」
      const bracketMatch = seg.match(/[《「『【]([^》」』】]{2,36})[》」』】]/);
      if (bracketMatch && hasNativeAsianScript(bracketMatch[1])) {
        const inner = bracketMatch[1].trim();
        originalTitle ??= inner;
        nativeQueries.push(inner);
      }

      // Handle "Song Title - Artist" or "Artist - Song Title"
      const dashParts = seg
        .split(/\s*[-–—]\s*/)
        .map((p) => p.replace(/[《》「」『』【】]/g, '').trim())
        .filter(Boolean);

      if (dashParts.length >= 2) {
        const p0Native = hasNativeAsianScript(dashParts[0]);
        const p1Native = hasNativeAsianScript(dashParts[1]);

        if (p0Native) {
          const cleanSong = dashParts[0].replace(/^(原唱|歌名|曲名|歌曲|原曲)\s*[:：]\s*/, '').trim();
          const cleanArtist = dashParts[1]
            .replace(/^(原唱|歌手|演唱)\s*[:：]\s*/, '')
            .split(/[,，、&x×]/i)[0]
            .trim();
          if (cleanSong.length >= 2 && cleanSong.length <= 42) {
            originalTitle ??= cleanSong;
            if (cleanArtist && cleanArtist.length <= 30) {
              originalArtist ??= cleanArtist;
            }
            nativeQueries.push(cleanSong);
            if (cleanArtist) {
              nativeQueries.push(`${cleanSong} ${cleanArtist}`);
            }
          }
        }
        if (p1Native && !p0Native) {
          const cleanSong = dashParts[1].replace(/^(原唱|歌名|曲名|歌曲|原曲)\s*[:：]\s*/, '').trim();
          if (cleanSong.length >= 2 && cleanSong.length <= 42) {
            originalTitle ??= cleanSong;
            nativeQueries.push(cleanSong);
          }
        }
      } else {
        const cleaned = seg
          .replace(/[《》「」『』【】]/g, '')
          .replace(/^(原唱|歌名|曲名|歌曲|原曲)\s*[:：]\s*/, '')
          .trim();
        if (cleaned.length >= 2 && cleaned.length <= 36 && !CREDIT_LINE_REGEX.test(cleaned)) {
          originalTitle ??= cleaned;
          nativeQueries.push(cleaned);
        }
      }
    }
  }

  return {
    queries: Array.from(new Set(nativeQueries)).slice(0, 8),
    originalTitle,
    originalArtist,
  };
}

/**
 * Extracts the first real singing lyric line from an LRCLIB record for clean preview display.
 */
export function extractPreviewLine(track: LrclibTrack): string {
  const raw = track.syncedLyrics || track.plainLyrics || '';
  if (!raw) return '';
  const lines = raw.split(/\r?\n/);
  for (const line of lines) {
    const text = line.replace(/\[\d{1,2}:\d{2}(?:\.\d{1,3})?\]/g, '').trim();
    if (!text || text.length < 2) continue;
    if (CREDIT_LINE_REGEX.test(text)) continue;
    return text.slice(0, 64);
  }
  return '';
}

function countMeaningfulLines(rawLyrics: string): number {
  let count = 0;
  for (const line of rawLyrics.split(/\r?\n/)) {
    const text = line.replace(/\[\d{1,2}:\d{2}(?:\.\d{1,3})?\]/g, '').trim();
    if (text.length >= 2 && !CREDIT_LINE_REGEX.test(text)) {
      count += 1;
    }
  }
  return count;
}

export interface RankContext {
  rawTitle?: string;
  descriptionText?: string;
  durationSec?: number;
  nativeTitles?: string[];
  preferNativeScript?: boolean;
}

export interface RankedLrclibResult {
  match: LrclibTrack | null;
  candidates: LrclibTrack[];
  noNativeSyncedReason?: string;
}

/**
 * Deduplicates and ranks LRCLIB candidates across four dimensions:
 * 1. Synced LRC availability (strongly preferred over plainLyrics)
 * 2. Native script fidelity (rejects translated fan-sub LRCs on subtitled uploads)
 * 3. Video duration proximity (matches exact YouTube edit vs extended/DJ/cover versions)
 * 4. Lyric quality & native title match
 */
export function rankLrclibCandidates(
  rawCandidates: LrclibTrack[],
  context: RankContext
): RankedLrclibResult {
  const byId = new Map<number, LrclibTrack>();
  for (const c of rawCandidates) {
    if (!c || (!c.syncedLyrics && !c.plainLyrics)) continue;
    if (!byId.has(c.id)) {
      byId.set(c.id, c);
    }
  }

  const preferNative =
    context.preferNativeScript ??
    isSubtitledForeignUpload(context.rawTitle || '', context.descriptionText || '');

  const videoWantsRemix = REMIX_VARIANT_REGEX.test(context.rawTitle || '');
  const normalizedNativeTitles = (context.nativeTitles ?? [])
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.length >= 2);

  const scored: LrclibTrack[] = Array.from(byId.values()).map((c) => {
    const isSynced = Boolean(c.syncedLyrics && c.syncedLyrics.trim().length > 0);
    const body = c.syncedLyrics || c.plainLyrics || '';
    const nativeChars = countNativeScriptChars(body);
    const hasNative = nativeChars >= 6 || (nativeChars >= 2 && hasNativeAsianScript(c.trackName || ''));
    const meaningfulLines = countMeaningfulLines(body);
    const durationDeltaSec =
      context.durationSec && context.durationSec > 0 && c.duration && c.duration > 0
        ? Math.abs(Math.round(c.duration - context.durationSec))
        : undefined;

    let score = 0;

    // 1. Synced timestamps are critical for accurate karaoke sync
    score += isSynced ? 120 : 10;

    // 2. Native script fidelity
    if (preferNative) {
      if (hasNative) {
        score += 100;
        // Bonus for full native lyrics (Chinese Hanzi / Kana / Hangul) rather than 1 line of credit
        if (nativeChars >= 40) score += 25;
      } else {
        score -= 160;
      }
    }

    // 3. Duration proximity against real video duration
    if (typeof durationDeltaSec === 'number') {
      if (durationDeltaSec <= 2) score += 75;
      else if (durationDeltaSec <= 5) score += 55;
      else if (durationDeltaSec <= 10) score += 30;
      else if (durationDeltaSec <= 20) score += 5;
      else if (durationDeltaSec <= 40) score -= 25;
      else score -= 55;
    }

    // 4. Exact native title match bonus
    const lowerTrack = (c.trackName || '').toLowerCase();
    if (normalizedNativeTitles.some((nt) => lowerTrack.includes(nt) || nt.includes(lowerTrack))) {
      score += 35;
    }

    // 5. Penalize remix/DJ/instrumental/cover variants unless the video itself asks for one
    const candidateLabel = `${c.trackName || ''} ${c.artistName || ''} ${c.albumName || ''}`;
    if (!videoWantsRemix && REMIX_VARIANT_REGEX.test(candidateLabel)) {
      score -= 40;
    }

    // 6. Lyric line density / cleanliness
    if (meaningfulLines >= 12) score += 15;
    else if (meaningfulLines < 5) score -= 35;

    return {
      ...c,
      isSynced,
      hasNativeScript: hasNative,
      durationDeltaSec,
      previewLine: extractPreviewLine(c),
      score,
    };
  });

  scored.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));

  if (scored.length === 0) {
    return {
      match: null,
      candidates: [],
      noNativeSyncedReason: preferNative
        ? 'No native-language synced LRC found on LRCLIB for this song. Start Live Audio Listening or search manually.'
        : undefined,
    };
  }

  // Strict native-first policy on subtitled/Asian uploads:
  // 1. Prefer native-script synced LRC first.
  // 2. Fall back to native-script plain lyrics (shown with estimated-timing notice + Live Listening shortcut).
  // 3. Strictly reject non-native translated fan-sub LRCs from auto-pick.
  if (preferNative) {
    const bestNativeSynced = scored.find((c) => c.hasNativeScript && c.isSynced);
    if (bestNativeSynced) {
      return {
        match: bestNativeSynced,
        candidates: scored,
      };
    }

    const bestNativePlain = scored.find((c) => c.hasNativeScript);
    if (bestNativePlain) {
      return {
        match: bestNativePlain,
        candidates: scored,
      };
    }

    return {
      match: null,
      candidates: scored,
      noNativeSyncedReason:
        'Only translated fan-sub lyrics were found on LRCLIB (no native Chinese/Japanese/Korean lyrics). Start Live Audio Listening or search with the original song title.',
    };
  }

  return {
    match: scored[0] ?? null,
    candidates: scored,
  };
}

/**
 * Checks whether a previously saved track in browser storage is a stale translated fan-sub match
 * on a subtitled foreign upload (e.g., Vietnamese text saved for a "[Vietsub + Pinyin]" Chinese song).
 */
export function isStaleNonNativeCachedTrack(
  track: AnnotatedTrack,
  rawTitle: string,
  descriptionText = ''
): boolean {
  if (track.source !== 'lrc') return false;
  if (!isSubtitledForeignUpload(rawTitle, descriptionText)) return false;

  const combinedOriginal = track.lines.map((l) => l.original).join('');
  if (countNativeScriptChars(combinedOriginal) >= 6) {
    return false;
  }

  // Track has virtually no native CJK/Kana/Hangul script despite video being a subtitled Asian upload
  return true;
}

/**
 * Detects the dominant native Asian language name if present in a lyric sample.
 */
export function detectNativeScriptKind(text: string): 'zh' | 'ja' | 'ko' | null {
  if (HANGUL_REGEX.test(text)) return 'ko';
  if (KANA_REGEX.test(text)) return 'ja';
  if (HANZI_REGEX.test(text)) return 'zh';
  return null;
}
