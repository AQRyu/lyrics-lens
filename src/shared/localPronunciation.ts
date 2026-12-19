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
