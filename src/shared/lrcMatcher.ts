import type { AnnotatedTrack, LrclibTrack } from './types.ts';
import { analyzeLrcTimestampQuality } from './timingSync.ts';

const HANZI_REGEX = /[\u4E00-\u9FFF]/;
const KANA_REGEX = /[\u3040-\u30FF]/;
const HANGUL_REGEX = /[\uAC00-\uD7AF]/;
const NATIVE_ASIAN_SCRIPT_REGEX = /[\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]/;

const SUBTITLED_UPLOAD_REGEX =
  /\b(vietsub|engsub|thaisub|indosub|sub\s*viet|pinyin|romaji|romanized|romanization|nhạc\s*trung|nhạc\s*hoa|nhạc\s*nhật|nhạc\s*hàn|c-?pop|j-?pop|k-?pop|douyin|tiktok\s*china|ost\s*vietsub)\b/i;

const REMIX_VARIANT_REGEX =
  /\b(dj|remix|sped\s*up|nightcore|slowed|reverb|8d|mashup|instrumental|karaoke|ver\.?\s*cover|piano\s*ver|guitar\s*ver|lofi)\b/i;

const LIVE_ACOUSTIC_VARIANT_REGEX =
  /(\blive\b|\bconcert\b|\bunplugged\b|\bacoustic\b|现场版?|現場版?|演唱会|演唱會)/i;

const CREDIT_LINE_REGEX =
  /^(trình\s*bày|ca\s*sĩ|sáng\s*tác|lời\s*việt|vietsub|sub|translator|edit|timing|encode|作词|作曲|编曲|演唱|制作人|混音|母带|和声|吉他|录音|监制|词\s*[:：]|曲\s*[:：]|[-—–_·•\s]+$)/i;

const CJK_BOILERPLATE_REGEX =
  /(動態歌詞|动态歌词|歌詞版|歌词版|純享版|纯享版|完整版|高清|無損|无损|現場版|现场版|官方|高音質|高音质|抖音|快手|熱歌|热歌|鈴聲|铃声|伴奏|翻唱|試聽|试听|音樂|音乐|合唱版|合聲版|合声版|純音樂|纯音乐|鋼琴版|钢琴版|lyrics?|mv|hd|4k|tiktok|douyin|vietsub|engsub|pinyin|karaoke|official)/i;

const CUSTOM_ARRANGEMENT_TITLE_REGEX =
  /(#?ai\s*cover\b|thanh\s*âm\s*huyễn\s*hóa\s*từ\s*ai|\bmashup\b|\bmedley\b|\bliên\s*khúc\b|串烧|串燒|\bhợp\s*xướng\b|合唱版|\bsped\s*up\b|\bslowed\b|\bnightcore\b|\bdj\s*remix\b|\b8d\s*audio\b|\bremix\b|\bcover\s*by\b|(?:r\s*&\s*b|rnb|lofi|lo-fi|acoustic|piano|guitar|jazz|rock|ballad|orchestral|symphonic)\s*ver(?:sion|\.)?\b|bản\s*đắm\s*chìm)/i;

const MULTI_ORIGINAL_SONG_DESC_REGEX =
  /(?:nguyên\s*khúc|original\s*songs?|bài\s*hát\s*gốc|原曲)\s*[:：][^\n]*\+[^\n]*/i;

const METADATA_LABEL_PREFIX_REGEX =
  /^(?:chinese|mandarin|japanese|korean|original(?:\s+title)?|song(?:\s+name)?|title|track|artist|singer|performer|ost|tên\s*gốc|tên\s*bài\s*hát|bài\s*hát|ca\s*sĩ|trình\s*bày|nhạc|原唱|歌名|曲名|歌曲|原曲|歌手|演唱)\s*[:：]\s*/i;

function stripMetadataLabelPrefix(text: string): string {
  return text.replace(METADATA_LABEL_PREFIX_REGEX, '').trim();
}

function stripBoilerplateBrackets(text: string): string {
  return text
    .replace(/[【\[（(《「『]([^】\]）)》」』]{1,42})[】\]）)》」』]/g, (full, inner: string) =>
      CJK_BOILERPLATE_REGEX.test(inner) ? ' ' : full
    )
    .replace(/\s+/g, ' ')
    .trim();
}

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

const DESC_FOREIGN_SONG_CUE_REGEX =
  /(?:vietsub|engsub|thaisub|indosub|pinyin|romaji|romanized|tên\s*gốc|bài\s*hát\s*gốc|nguyên\s*khúc|原唱|原曲|歌名|曲名|中文歌名|nhạc\s*trung|nhạc\s*hoa|nhạc\s*nhật|nhạc\s*hàn)/i;

/**
 * Detects whether a YouTube video title/description represents a subtitled foreign-language
 * music upload (e.g., "[Vietsub + Pinyin] ...", "[Engsub] ...") or lists native CJK/JP/KR cues.
 */
export function isSubtitledForeignUpload(rawTitle: string, descriptionText = ''): boolean {
  if (SUBTITLED_UPLOAD_REGEX.test(rawTitle)) return true;
  if (hasNativeAsianScript(rawTitle)) return true;
  if (
    descriptionText &&
    hasNativeAsianScript(descriptionText) &&
    DESC_FOREIGN_SONG_CUE_REGEX.test(descriptionText)
  ) {
    return true;
  }
  return false;
}

/**
 * Detects whether a YouTube music video is a custom AI cover, choir arrangement, mashup,
 * or heavily altered remix whose actual sung lyrics/timing will diverge from any studio LRC.
 */
export function isCustomArrangementOrMashup(
  rawTitle: string,
  descriptionText = ''
): { isCustom: boolean; reason?: string } {
  const titleMatch = rawTitle.match(CUSTOM_ARRANGEMENT_TITLE_REGEX);
  if (titleMatch) {
    return {
      isCustom: true,
      reason: `Detected custom arrangement/cover ("${titleMatch[0].trim()}") — using direct AI video transcription for accurate lyrics & sync.`,
    };
  }
  const descSlice = descriptionText.slice(0, 1200);
  if (MULTI_ORIGINAL_SONG_DESC_REGEX.test(descSlice)) {
    return {
      isCustom: true,
      reason:
        'Detected multi-song mashup in video description — using direct AI video transcription for exact bilingual/mashup lyrics.',
    };
  }
  const descAiMatch = descSlice.match(/(#ai\s*cover\b|thanh\s*âm\s*huyễn\s*hóa\s*từ\s*ai|\bmashup\b|合唱版)/i);
  if (descAiMatch) {
    return {
      isCustom: true,
      reason: `Detected custom AI cover/arrangement ("${descAiMatch[0].trim()}") — using direct AI video transcription.`,
    };
  }
  return { isCustom: false };
}

/**
 * Extracts native-script (Chinese / Japanese / Korean) song title & artist query candidates
 * from a YouTube title or description text at zero API cost.
 */
export function extractNativeQueriesFromText(text: string): {
  queries: string[];
  originalTitle?: string;
  originalArtist?: string;
  nativePairs: Array<[string, string]>;
} {
  if (!text || !hasNativeAsianScript(text)) {
    return { queries: [], nativePairs: [] };
  }

  const lines = text.split(/\r?\n/).slice(0, 10);
  const nativeQueries: string[] = [];
  const nativePairs: Array<[string, string]> = [];
  let originalTitle: string | undefined;
  let originalArtist: string | undefined;

  for (const rawLine of lines) {
    // Strip hashtags (#周林枫) and boilerplate brackets (【動態歌詞Lyrics】, (抖音/TikTok))
    const lineWithoutTags = stripBoilerplateBrackets(rawLine.replace(/#[^\s#]+/g, ' '));
    if (!lineWithoutTags || !hasNativeAsianScript(lineWithoutTags)) continue;

    if (/^(subscribe|facebook|instagram|tiktok|fanpage|link|email|contact|copyright|©)/i.test(lineWithoutTags)) {
      continue;
    }

    const segments = lineWithoutTags
      .split(/[\/|｜]/)
      .map((s) => s.trim())
      .filter(Boolean);

    for (const seg of segments) {
      if (!hasNativeAsianScript(seg)) continue;

      // Extract native CJK/Kana/Hangul titles wrapped in quotes/brackets/parentheses, e.g. "(幸而)" or "《我借人间二两墨》"
      const parenMatches = seg.matchAll(/[《「『【(（]([^》」』】)）]{1,36})[》」』】)）]/g);
      for (const pm of parenMatches) {
        const inner = pm[1].trim();
        if (inner && hasNativeAsianScript(inner) && !CJK_BOILERPLATE_REGEX.test(inner)) {
          originalTitle ??= inner;
          nativeQueries.push(inner);
        }
      }

      const dashParts = seg
        .split(/\s*[-–—]\s*/)
        .map((p) => p.replace(/[《》「」『』【】]/g, '').trim())
        .filter((p) => p.length > 0 && !CJK_BOILERPLATE_REGEX.test(p));

      if (dashParts.length >= 2) {
        const p0Native = hasNativeAsianScript(dashParts[0]);
        const p1Native = hasNativeAsianScript(dashParts[1]);

        if (p0Native && p1Native) {
          const clean0 = stripMetadataLabelPrefix(dashParts[0]);
          const clean1 = stripMetadataLabelPrefix(dashParts[1])
            .split(/[,，、&×]|\s+x\s+/i)[0]
            .trim();
          const minOk0 = clean0.length >= 2 || (clean0.length === 1 && hasNativeAsianScript(clean0));
          const minOk1 = clean1.length >= 2 || (clean1.length === 1 && hasNativeAsianScript(clean1));
          if (minOk0 && minOk1) {
            nativeQueries.push(`${clean0} ${clean1}`);
            if (clean0.length >= 2) nativeQueries.push(clean0);
            if (clean1.length >= 2) nativeQueries.push(clean1);
            nativePairs.push([clean0, clean1]);
            const firstExplicitlyTitle =
              /^(?:chinese|mandarin|japanese|korean|original|song|title|track|tên\s*gốc|bài\s*hát|歌名|曲名|歌曲|原曲)\s*[:：]/i.test(
                dashParts[0]
              );
            const secondLooksLikeArtistList =
              firstExplicitlyTitle ||
              /[,，、&×]/.test(dashParts[1]) ||
              /^(歌手|演唱|原唱|artist|singer|ca\s*sĩ)\s*[:：]/i.test(dashParts[1]) ||
              (/[A-Za-z]/.test(clean1) && !/[A-Za-z]/.test(clean0)) ||
              (clean0.length === 1 && clean1.length >= 2);
            if (secondLooksLikeArtistList) {
              originalTitle ??= clean0;
              originalArtist ??= clean1;
            } else {
              originalTitle ??= clean1;
              originalArtist ??= clean0;
            }
          }
        } else if (p0Native) {
          const cleanSong = stripMetadataLabelPrefix(dashParts[0]);
          const cleanArtist = stripMetadataLabelPrefix(dashParts[1])
            .split(/[,，、&×]|\s+x\s+/i)[0]
            .trim();
          const songOk = cleanSong.length >= 2 || (cleanSong.length === 1 && hasNativeAsianScript(cleanSong));
          if (songOk && cleanSong.length <= 42) {
            originalTitle ??= cleanSong;
            if (cleanArtist && cleanArtist.length <= 30) {
              originalArtist ??= cleanArtist;
            }
            if (cleanArtist) {
              nativeQueries.push(`${cleanSong} ${cleanArtist}`);
            }
            if (cleanSong.length >= 2) {
              nativeQueries.push(cleanSong);
            }
          }
        } else if (p1Native) {
          const cleanSong = stripMetadataLabelPrefix(dashParts[1]);
          const songOk = cleanSong.length >= 2 || (cleanSong.length === 1 && hasNativeAsianScript(cleanSong));
          if (songOk && cleanSong.length <= 42) {
            originalTitle ??= cleanSong;
            if (cleanSong.length >= 2) nativeQueries.push(cleanSong);
          }
        }
      } else {
        const cleaned = stripMetadataLabelPrefix(seg.replace(/[《》「」『』【】]/g, ''));
        const lenOk = cleaned.length >= 2 || (cleaned.length === 1 && hasNativeAsianScript(cleaned));
        if (
          lenOk &&
          cleaned.length <= 36 &&
          !CREDIT_LINE_REGEX.test(cleaned) &&
          !CJK_BOILERPLATE_REGEX.test(cleaned)
        ) {
          originalTitle ??= cleaned;
          if (cleaned.length >= 2) nativeQueries.push(cleaned);
        }
      }
    }
  }

  return {
    queries: Array.from(new Set(nativeQueries)).slice(0, 8),
    originalTitle,
    originalArtist,
    nativePairs: nativePairs.slice(0, 4),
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
  expectedTitle?: string;
  descriptionText?: string;
  durationSec?: number;
  nativeTitles?: string[];
  nativeArtists?: string[];
  nativePairs?: Array<[string, string]>;
  preferNativeScript?: boolean;
}

export interface RankedLrclibResult {
  match: LrclibTrack | null;
  candidates: LrclibTrack[];
  noNativeSyncedReason?: string;
}

function detectExpectedScriptFromMetadata(rawTitle: string, descriptionText: string): 'zh' | 'ja' | 'ko' | null {
  const combined = `${rawTitle} ${descriptionText}`;
  if (HANGUL_REGEX.test(combined) || /\b(k-?pop|nhạc\s*hàn|korean|hangul)\b/i.test(combined)) {
    return 'ko';
  }
  if (KANA_REGEX.test(combined) || /\b(j-?pop|nhạc\s*nhật|romaji|japanese|anime\s*ost)\b/i.test(combined)) {
    return 'ja';
  }
  if (
    HANZI_REGEX.test(combined) ||
    /\b(c-?pop|nhạc\s*trung|nhạc\s*hoa|pinyin|douyin|chinese|mandarin|ost\s*thế\s*giới|cổ\s*phong)\b/i.test(
      combined
    )
  ) {
    return 'zh';
  }
  return null;
}

/**
 * Deduplicates and ranks multi-provider candidates (LRCLIB, Kugou, NetEase) across four dimensions:
 * 1. Synced LRC availability (strongly preferred over plainLyrics)
 * 2. Native script fidelity & language-family guard (rejects fan-subs and wrong-language songs)
 * 3. Video duration proximity (matches exact YouTube edit vs extended/DJ/cover versions)
 * 4. Exact song title & artist (including bidirectional A - B pairs) + lyric cleanliness
 */
export function rankLrclibCandidates(
  rawCandidates: LrclibTrack[],
  context: RankContext
): RankedLrclibResult {
  const byKey = new Map<string, LrclibTrack>();
  for (const c of rawCandidates) {
    if (!c || (!c.syncedLyrics && !c.plainLyrics)) continue;
    const key = `${c.provider || 'lrclib'}:${c.id}`;
    if (!byKey.has(key)) {
      byKey.set(key, { ...c, provider: c.provider || 'lrclib' });
    }
  }

  const preferNative =
    context.preferNativeScript ??
    isSubtitledForeignUpload(context.rawTitle || '', context.descriptionText || '');
  const expectedScript = detectExpectedScriptFromMetadata(
    context.rawTitle || '',
    context.descriptionText || ''
  );

  const videoWantsRemix = REMIX_VARIANT_REGEX.test(context.rawTitle || '');
  const videoWantsLiveOrAcoustic = LIVE_ACOUSTIC_VARIANT_REGEX.test(context.rawTitle || '');
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const normalizedNativeTitles = Array.from(
    new Set(
      [...(context.nativeTitles ?? []), ...(context.expectedTitle ? [context.expectedTitle] : [])]
        .map((t) => norm(stripMetadataLabelPrefix(t)))
        .filter((t) => t.length >= 2 || (t.length === 1 && hasNativeAsianScript(t)))
    )
  );
  const normalizedNativeArtists = (context.nativeArtists ?? [])
    .map((a) => norm(stripMetadataLabelPrefix(a)))
    .filter((a) => a.length >= 2);
  const normalizedPairs = (context.nativePairs ?? [])
    .map(([a, b]) => [norm(stripMetadataLabelPrefix(a)), norm(stripMetadataLabelPrefix(b))] as const)
    .filter(
      ([a, b]) =>
        (a.length >= 2 || (a.length === 1 && hasNativeAsianScript(a))) &&
        (b.length >= 2 || (b.length === 1 && hasNativeAsianScript(b)))
    );

  const matchesToken = (haystack: string, needle: string) =>
    haystack === needle ||
    (needle.length >= 2 && haystack.includes(needle)) ||
    (needle.length >= 2 &&
      haystack.length >= Math.max(2, Math.ceil(needle.length * 0.5)) &&
      needle.includes(haystack));

  const scored: LrclibTrack[] = Array.from(byKey.values()).map((c) => {
    const isSynced = Boolean(c.syncedLyrics && c.syncedLyrics.trim().length > 0);
    const body = c.syncedLyrics || c.plainLyrics || '';
    const nativeChars = countNativeScriptChars(body);
    const bodyLetters = (body.replace(/\[\d{1,2}:\d{2}(?:\.\d{1,3})?\]/g, '').match(/\p{L}/gu) ?? []).length;
    const kanaCount = (body.match(/[\u3040-\u30FF]/g) ?? []).length;
    const hangulCount = (body.match(/[\uAC00-\uD7AF]/g) ?? []).length;
    const hanziCount = (body.match(/[\u4E00-\u9FFF]/g) ?? []).length;

    const wrongAsianScript =
      (expectedScript === 'zh' && (kanaCount >= 6 || hangulCount >= 6)) ||
      (expectedScript === 'ko' && hangulCount < 4 && (kanaCount >= 6 || hanziCount >= 12)) ||
      (expectedScript === 'ja' && hangulCount >= 6);

    // Reverse script guard: when the video is NOT a subtitled/Asian-script upload (e.g. Vietnamese or English),
    // reject tracks whose lyrics/title are overwhelmingly Chinese/Japanese/Korean script.
    const unexpectedAsianLyrics =
      !preferNative &&
      !expectedScript &&
      (nativeChars >= 12 && nativeChars / Math.max(1, bodyLetters) > 0.25 ||
        (hasNativeAsianScript(c.trackName || '') && nativeChars >= 6));

    const hasNative =
      !wrongAsianScript &&
      (nativeChars >= 6 || (nativeChars >= 2 && hasNativeAsianScript(c.trackName || '')));
    const meaningfulLines = countMeaningfulLines(body);
    const durationDeltaSec =
      context.durationSec && context.durationSec > 0 && c.duration && c.duration > 0
        ? Math.abs(Math.round(c.duration - context.durationSec))
        : undefined;

    let score = 0;

    score += isSynced ? 120 : 10;

    if (preferNative) {
      if (hasNative) {
        score += 100;
        if (nativeChars >= 40) score += 25;
      } else {
        score -= 180;
      }
    } else if (unexpectedAsianLyrics) {
      score -= 240;
    } else if (wrongAsianScript) {
      score -= 150;
    }

    if (isSynced) {
      const tsQuality = analyzeLrcTimestampQuality(c.syncedLyrics, context.durationSec);
      score += tsQuality.qualityScoreDelta;
    }

    if (typeof durationDeltaSec === 'number') {
      if (durationDeltaSec <= 1) score += 85;
      else if (durationDeltaSec <= 3) score += 70;
      else if (durationDeltaSec <= 6) score += 50;
      else if (durationDeltaSec <= 12) score += 25;
      else if (durationDeltaSec <= 22) score += 0;
      else if (durationDeltaSec <= 40) score -= 30;
      else score -= 65;
    }

    const baseTrackTitle = (c.trackName || '').replace(/\s*[\(（\[【].*?[\)）\]】]\s*/g, '').trim();
    const normTrack = norm(c.trackName || '');
    const normBaseTrack = norm(baseTrackTitle);
    const normArtist = norm(c.artistName || '');
    const combinedMeta = `${normTrack}${normArtist}`;

    let pairMatched = false;
    if (normalizedPairs.length > 0) {
      for (const [pA, pB] of normalizedPairs) {
        const directExact =
          (normTrack === pA || normBaseTrack === pA) && matchesToken(normArtist, pB);
        const swappedExact =
          (normTrack === pB || normBaseTrack === pB) && matchesToken(normArtist, pA);
        const bothInMeta = matchesToken(combinedMeta, pA) && matchesToken(combinedMeta, pB);
        if (directExact || swappedExact) {
          score += 155;
          pairMatched = true;
          break;
        } else if (bothInMeta) {
          score += 125;
          pairMatched = true;
          break;
        }
      }
    }

    if (!pairMatched && normalizedNativeTitles.length > 0) {
      const exactTitleHit = normalizedNativeTitles.some(
        (nt) => normTrack === nt || normBaseTrack === nt
      );
      const partialTitleHit =
        !exactTitleHit &&
        normalizedNativeTitles.some(
          (nt) =>
            (nt.length >= 2 && normTrack.includes(nt)) ||
            (nt.length >= 2 &&
              normTrack.length >= Math.max(2, Math.ceil(nt.length * 0.5)) &&
              nt.includes(normTrack))
        );
      if (exactTitleHit) {
        score += 110;
      } else if (partialTitleHit) {
        score += 75;
      } else {
        score -= 75;
      }
    }

    if (!pairMatched && normalizedNativeArtists.length > 0 && normArtist) {
      const artistHit = normalizedNativeArtists.some(
        (na) => normArtist.includes(na) || na.includes(normArtist)
      );
      if (artistHit) score += 35;
    }

    // Prefer clean canonical track titles over messy numbered/underscored scraper filenames
    if (/^\d{3,}[.\-_]/.test(c.trackName || '') || /_$/.test((c.trackName || '').trim())) {
      score -= 12;
    }

    const candidateLabel = `${c.trackName || ''} ${c.artistName || ''} ${c.albumName || ''}`;
    if (!videoWantsRemix && REMIX_VARIANT_REGEX.test(candidateLabel)) {
      score -= 40;
    }
    const candidateIsLiveOrAcoustic = LIVE_ACOUSTIC_VARIANT_REGEX.test(candidateLabel);
    if (!videoWantsLiveOrAcoustic && candidateIsLiveOrAcoustic) {
      score -= 30;
    } else if (videoWantsLiveOrAcoustic && candidateIsLiveOrAcoustic) {
      score += 20;
    }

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

  // Reverse script guard for non-Asian songs (e.g., Vietnamese, English, European):
  // Never auto-pick an overwhelmingly Chinese/Japanese/Korean track when the video itself has no Asian script cues.
  const validNonAsianCandidates = !expectedScript
    ? scored.filter((c) => {
        const body = c.syncedLyrics || c.plainLyrics || '';
        const nativeChars = countNativeScriptChars(body);
        const bodyLetters = (
          body.replace(/\[\d{1,2}:\d{2}(?:\.\d{1,3})?\]/g, '').match(/\p{L}/gu) ?? []
        ).length;
        const isAsianTrack =
          (nativeChars >= 12 && nativeChars / Math.max(1, bodyLetters) > 0.25) ||
          (hasNativeAsianScript(c.trackName || '') && nativeChars >= 6);
        return !isAsianTrack;
      })
    : scored;

  const bestCandidate = validNonAsianCandidates[0] ?? null;

  // Reject wildly out-of-sync cover matches (> 25s duration mismatch on an explicit cover upload)
  const isCoverVideo = /\bcover\b/i.test(context.rawTitle || '');
  if (
    bestCandidate &&
    isCoverVideo &&
    typeof bestCandidate.durationDeltaSec === 'number' &&
    bestCandidate.durationDeltaSec > 25
  ) {
    return {
      match: null,
      candidates: scored,
      noNativeSyncedReason: `Database lyrics duration differs by ${bestCandidate.durationDeltaSec}s from this cover — using AI transcription for accurate sync.`,
    };
  }

  return {
    match: bestCandidate,
    candidates: scored,
  };
}

/**
 * Checks whether a previously saved track in browser storage is a stale wrong-language match:
 * 1) Non-Asian lyrics saved on a subtitled Asian upload (e.g., Vietnamese fan-sub on a [Vietsub + Pinyin] Chinese song).
 * 2) Chinese/Japanese/Korean lyrics mistakenly saved on a non-Asian song (e.g., Chinese Kugou hit on a Vietnamese song).
 */
export function isStaleNonNativeCachedTrack(
  track: AnnotatedTrack,
  rawTitle: string,
  descriptionText = ''
): boolean {
  if (track.source !== 'lrc') return false;
  if (track.isInstrumental || track.provider === 'youtube-ai') return false;

  const combinedOriginal = track.lines.map((l) => l.original).join('');
  const nativeChars = countNativeScriptChars(combinedOriginal);
  const expectsAsian = isSubtitledForeignUpload(rawTitle, descriptionText);

  if (expectsAsian) {
    return nativeChars < 6;
  }

  // Non-Asian song mistakenly cached a Chinese/Japanese/Korean database match
  if (rawTitle.trim().length > 0 && nativeChars >= 12) {
    const totalLetters = (combinedOriginal.match(/\p{L}/gu) ?? []).length;
    if (nativeChars / Math.max(1, totalLetters) > 0.25) {
      return true;
    }
  }

  return false;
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
