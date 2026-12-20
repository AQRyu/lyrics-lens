import { pinyin } from 'pinyin-pro';
import type { LrcLine } from './types.ts';

const HANZI_REGEX = /[\u4E00-\u9FFF]/;
const JAPANESE_KANA_REGEX = /[\u3040-\u30FF]/;
const KOREAN_HANGUL_REGEX = /[\uAC00-\uD7AF]/;

/**
 * Returns true if the lyric set is predominantly Chinese (contains Hanzi and no Japanese Kana / Korean Hangul).
 */
export function isChineseLyrics(lines: Array<{ original: string }>): boolean {
  const joined = lines.map((l) => l.original).join('');
  return (
    HANZI_REGEX.test(joined) &&
    !JAPANESE_KANA_REGEX.test(joined) &&
    !KOREAN_HANGUL_REGEX.test(joined)
  );
}

/**
 * Generates accurate tone-marked Pinyin for a single Chinese lyric line locally in <1ms.
 * Returns empty string for non-Chinese text.
 */
export function generateLocalPinyinLine(text: string): string {
  const trimmed = text.trim();
  if (!trimmed || !HANZI_REGEX.test(trimmed)) return '';
  if (JAPANESE_KANA_REGEX.test(trimmed) || KOREAN_HANGUL_REGEX.test(trimmed)) return '';
  try {
    return pinyin(trimmed, {
      toneType: 'symbol',
      nonZh: 'consecutive',
      v: true,
    })
      .replace(/\s+/g, ' ')
      .trim();
  } catch {
    return '';
  }
}

/**
 * Pre-fills accurate tone-marked Pinyin for Chinese tracks so users see Pinyin immediately
 * (both while gemini-4-hydrogen is annotating and as an instant offline fallback if API quota is reached).
 */
export function buildInstantPronunciationMap(lines: LrcLine[]): {
  detectedLanguage: string;
  pronunciationSystem: string;
  byIndex: string[];
} {
  if (!isChineseLyrics(lines)) {
    return {
      detectedLanguage: 'Annotating...',
      pronunciationSystem: 'Pending',
      byIndex: lines.map(() => ''),
    };
  }

  return {
    detectedLanguage: 'Mandarin Chinese',
    pronunciationSystem: 'Tone-marked Pinyin',
    byIndex: lines.map((line) => generateLocalPinyinLine(line.original)),
  };
}

const CANTONESE_HINT_REGEX = /\b(cantonese|yue|jyutping|yale)\b|粤语|粵語|廣東話|广东话/i;
const JYUTPING_PATTERN_REGEX = /(?:^|\s)[a-z]{1,6}[1-6](?:\s+[a-z]{1,6}[1-6]){1,}/i;

export function isCantoneseLanguageHint(
  detectedLanguage?: string,
  pronunciationSystem?: string
): boolean {
  const combined = `${detectedLanguage ?? ''} ${pronunciationSystem ?? ''}`;
  return CANTONESE_HINT_REGEX.test(combined);
}

/**
 * Post-annotation safeguard: if the original line is Mandarin Chinese (contains Hanzi and no
 * Kana/Hangul), guarantee accurate tone-marked Pinyin — while preserving Cantonese Jyutping
 * verbatim when the track or line uses Cantonese pronunciation.
 */
export function ensureReliablePronunciation(
  original: string,
  modelPronunciation: string | undefined,
  fallbackLocal?: string,
  options?: { detectedLanguage?: string; pronunciationSystem?: string }
): string {
  const candidate = (modelPronunciation ?? '').trim();
  const isCantonese =
    isCantoneseLanguageHint(options?.detectedLanguage, options?.pronunciationSystem) ||
    JYUTPING_PATTERN_REGEX.test(candidate);

  if (isCantonese && candidate && !HANZI_REGEX.test(candidate) && /[a-zA-Z]/.test(candidate)) {
    return candidate;
  }

  const localPinyin = fallbackLocal || generateLocalPinyinLine(original);

  if (localPinyin) {
    // If model returned blank, echoed Hanzi back, or lacked Latin/tone Pinyin, use exact local Pinyin
    if (!candidate || HANZI_REGEX.test(candidate) || !/[a-zA-Z]/.test(candidate)) {
      return localPinyin;
    }
    // If model returned Vietnamese-style diacritics (ơ/ư/đ/ă/ê/ô) instead of Pinyin, replace with true Pinyin
    if (/[ơưđăêôƠƯĐĂÊÔ]/.test(candidate)) {
      return localPinyin;
    }
    // If model forgot tone marks completely (plain ASCII without diacritics), prefer tone-marked local Pinyin
    if (!/[āáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜ]/.test(candidate)) {
      return localPinyin;
    }
    return candidate;
  }

  return candidate;
}

