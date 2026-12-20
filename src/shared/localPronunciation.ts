import { pinyin } from 'pinyin-pro';
import type { LrcLine, PronunciationStyle } from './types.ts';

const HANZI_REGEX = /[\u4E00-\u9FFF]/;
const JAPANESE_KANA_REGEX = /[\u3040-\u30FF]/;
const KOREAN_HANGUL_REGEX = /[\uAC00-\uD7AF]/;
const NON_LATIN_SCRIPT_REGEX =
  /[\u0370-\u03FF\u0400-\u052F\u0590-\u06FF\u0900-\u0D7F\u0E00-\u0E7F\u1100-\u11FF\u3040-\u30FF\u3130-\u318F\u3400-\u9FFF\uAC00-\uD7AF]/;

// Distinctively Vietnamese accented letters that never appear in English, Pinyin, or Romaji
const VIETNAMESE_DIACRITIC_REGEX =
  /[ăâđêôơưĂÂĐÊÔƠƯảãạằắẳẵặầấẩẫậẻẽẹềếểễệỉĩịỏõọồốổỗộờớởỡợủũụừứửữựỷỹỵẢÃẠẰẮẲẴẶẦẤẨẪẬẺẼẸỀẾỂỄỆỈĨỊỎÕỌỒỐỔỖỘỜỚỞỠỢỦŨỤỪỨỬỮỰỶỸỴ]/g;

// Strictly Cantonese vernacular characters (very rare or absent in standard Mandarin lyrics)
const CANTONESE_CHAR_REGEX = /[嘅係唔喺咗啲嘢冇佢乜咁睇諗講嚟畀俾搵嗰瞓唞]/g;

const CANTONESE_HINT_REGEX = /\b(cantonese|yue|jyutping|yale|cantopop)\b|粤语|粵語|廣東話|广东话|香港版/i;
const JYUTPING_PATTERN_REGEX = /(?:^|\s)[a-z]{1,6}[1-6](?:\s+[a-z]{1,6}[1-6]){1,}/i;
const PINYIN_TONE_REGEX = /[āáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜ]/i;
const COMMON_ENGLISH_WORD_REGEX =
  /\b(the|you|and|for|that|with|this|love|know|need|stay|when|what|just|like|don't|can't|i'm|your|never|feel|heart|time|night|baby|yeah|want|back|down|away|from|have|been|will|would|could|should)\b/gi;

export type LyricsLanguageProfile =
  | 'zh-mandarin'
  | 'zh-cantonese'
  | 'ja'
  | 'ko'
  | 'vi'
  | 'en'
  | 'mixed'
  | 'other';

export interface LanguageDetectionMeta {
  title?: string;
  artist?: string;
  detectedLanguage?: string;
  pronunciationSystem?: string;
}

export function isCantoneseLanguageHint(
  detectedLanguage?: string,
  pronunciationSystem?: string,
  title?: string,
  artist?: string
): boolean {
  const combined = `${detectedLanguage ?? ''} ${pronunciationSystem ?? ''} ${title ?? ''} ${artist ?? ''}`;
  return CANTONESE_HINT_REGEX.test(combined);
}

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
 * Deterministically classifies a song's lyrics into one of our 5 core listening languages
 * (Mandarin, Cantonese, Japanese, Korean, Vietnamese, English) or mixed/other.
 */
export function detectLyricsLanguageProfile(
  lines: Array<{ original: string }>,
  meta?: LanguageDetectionMeta
): LyricsLanguageProfile {
  const joined = lines.map((l) => l.original).join('\n');
  if (!joined.trim()) return 'other';

  const hanziCount = (joined.match(/[\u4E00-\u9FFF]/g) ?? []).length;
  const kanaCount = (joined.match(/[\u3040-\u30FF]/g) ?? []).length;
  const hangulCount = (joined.match(/[\uAC00-\uD7AF]/g) ?? []).length;
  const viDiacriticCount = (joined.match(VIETNAMESE_DIACRITIC_REGEX) ?? []).length;
  const cantoneseCharCount = (joined.match(CANTONESE_CHAR_REGEX) ?? []).length;
  const totalAsian = hanziCount + kanaCount + hangulCount;

  // Bilingual Asian + Vietnamese mashup (e.g., Cantonese + Vietnamese)
  if (totalAsian >= 8 && viDiacriticCount >= 8) {
    return 'mixed';
  }

  if (kanaCount >= 3) {
    return 'ja';
  }
  if (hangulCount >= 3) {
    return 'ko';
  }
  if (hanziCount >= 3) {
    if (
      cantoneseCharCount >= 2 ||
      isCantoneseLanguageHint(
        meta?.detectedLanguage,
        meta?.pronunciationSystem,
        meta?.title,
        meta?.artist
      )
    ) {
      return 'zh-cantonese';
    }
    return 'zh-mandarin';
  }

  // Pure Latin-script tracks (Vietnamese vs English vs other)
  if (NON_LATIN_SCRIPT_REGEX.test(joined)) {
    return 'other';
  }

  const totalLetters = (joined.match(/\p{L}/gu) ?? []).length;
  if (viDiacriticCount >= 4 || (totalLetters >= 20 && viDiacriticCount / totalLetters >= 0.03)) {
    return 'vi';
  }

  const englishHits = (joined.match(COMMON_ENGLISH_WORD_REGEX) ?? []).length;
  if (englishHits >= 3 || (totalLetters >= 12 && viDiacriticCount === 0 && englishHits >= 1)) {
    return 'en';
  }

  return 'other';
}

/**
 * Returns true when a song's lyrics are already 100% in the user's chosen target language
 * (e.g. Vietnamese lyrics when targetLanguage is Vietnamese, or English when targetLanguage is English),
 * allowing an instant zero-API fast path with no duplicate translation or pronunciation noise.
 */
export function isSameLanguageTrack(
  lines: Array<{ original: string }>,
  targetLanguage: string,
  meta?: LanguageDetectionMeta
): { isSame: boolean; languageLabel: string } {
  const profile = detectLyricsLanguageProfile(lines, meta);
  const normTarget = targetLanguage.trim().toLowerCase();

  if (profile === 'vi' && (normTarget === 'vietnamese' || normTarget === 'tiếng việt')) {
    return { isSame: true, languageLabel: 'Vietnamese' };
  }
  if (profile === 'en' && normTarget === 'english') {
    return { isSame: true, languageLabel: 'English' };
  }
  return { isSame: false, languageLabel: '' };
}

/**
 * Generates accurate tone-marked Pinyin for a single Mandarin Chinese lyric line locally in <1ms.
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

// ============================================================================
// Zero-dependency Korean Hangul -> Revised Romanization (Unicode Decomposition)
// ============================================================================
const KO_INITIALS = [
  'g', 'kk', 'n', 'd', 'tt', 'r', 'm', 'b', 'pp', 's', 'ss', '', 'j', 'jj', 'ch', 'k', 't', 'p', 'h',
];
const KO_MEDIALS = [
  'a', 'ae', 'ya', 'yae', 'eo', 'e', 'yeo', 'ye', 'o', 'wa', 'wae', 'oe', 'yo', 'u', 'wo', 'we', 'wi', 'yu', 'eu', 'ui', 'i',
];
const KO_FINALS = [
  '', 'k', 'k', 'k', 'n', 'n', 'n', 't', 'l', 'k', 'm', 'p', 'l', 'l', 'l', 'l', 'm', 'p', 'p', 't', 't', 'ng', 't', 't', 'k', 't', 'p', 't',
];

/**
 * Converts Korean Hangul syllables into clean Revised Romanization while preserving
 * inline English words, spaces, and punctuation verbatim (great for K-Pop mixed lines).
 */
export function romanizeKoreanLine(text: string, hyphenate = false): string {
  const trimmed = text.trim();
  if (!trimmed || !KOREAN_HANGUL_REGEX.test(trimmed)) return '';

  let out = '';
  let prevWasHangul = false;

  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code >= 0xac00 && code <= 0xd7a3) {
      const sIndex = code - 0xac00;
      const l = Math.floor(sIndex / 588);
      const v = Math.floor((sIndex % 588) / 28);
      const t = sIndex % 28;
      // Word-initial ㄹ sounds closer to 'r', final ㄹ is 'l'
      const initial = KO_INITIALS[l];
      const syllable = `${initial}${KO_MEDIALS[v]}${KO_FINALS[t]}`;
      if (prevWasHangul && hyphenate) {
        out += '-';
      }
      out += syllable;
      prevWasHangul = true;
    } else {
      out += trimmed[i];
      prevWasHangul = false;
    }
  }

  return out.replace(/\s+/g, ' ').trim();
}

// ============================================================================
// Zero-dependency Japanese Kana (Hiragana/Katakana) -> Hepburn Romaji
// ============================================================================
const KANA_DIGRAPHS: Record<string, string> = {
  きゃ: 'kya', きゅ: 'kyu', きょ: 'kyo',
  しゃ: 'sha', しゅ: 'shu', しょ: 'sho',
  ちゃ: 'cha', ちゅ: 'chu', ちょ: 'cho',
  にゃ: 'nya', にゅ: 'nyu', にょ: 'nyo',
  ひゃ: 'hya', ひゅ: 'hyu', ひょ: 'hyo',
  みゃ: 'mya', みゅ: 'myu', みょ: 'myo',
  りゃ: 'rya', りゅ: 'ryu', りょ: 'ryo',
  ぎゃ: 'gya', ぎゅ: 'gyu', ぎょ: 'gyo',
  じゃ: 'ja', じゅ: 'ju', じょ: 'jo',
  びゃ: 'bya', びゅ: 'byu', びょ: 'byo',
  ぴゃ: 'pya', ぴゅ: 'pyu', ぴょ: 'pyo',
  ふぁ: 'fa', ふぃ: 'fi', ふぇ: 'fe', ふぉ: 'fo',
  てぃ: 'ti', でぃ: 'di', うぃ: 'wi', うぇ: 'we', うぉ: 'wo',
  ヴぁ: 'va', ヴぃ: 'vi', ヴぇ: 've', ヴぉ: 'vo',
  しぇ: 'she', ちぇ: 'che', じぇ: 'je', つぁ: 'tsa',
};

const KANA_SINGLES: Record<string, string> = {
  あ: 'a', い: 'i', う: 'u', え: 'e', お: 'o',
  か: 'ka', き: 'ki', く: 'ku', け: 'ke', こ: 'ko',
  さ: 'sa', し: 'shi', す: 'su', せ: 'se', そ: 'so',
  た: 'ta', ち: 'chi', つ: 'tsu', て: 'te', と: 'to',
  な: 'na', に: 'ni', ぬ: 'nu', ね: 'ne', の: 'no',
  は: 'ha', ひ: 'hi', ふ: 'fu', へ: 'he', ほ: 'ho',
  ま: 'ma', み: 'mi', む: 'mu', め: 'me', も: 'mo',
  や: 'ya', ゆ: 'yu', よ: 'yo',
  ら: 'ra', り: 'ri', る: 'ru', れ: 're', ろ: 'ro',
  わ: 'wa', ゐ: 'wi', ゑ: 'we', を: 'o', ん: 'n',
  が: 'ga', ぎ: 'gi', ぐ: 'gu', げ: 'ge', ご: 'go',
  ざ: 'za', じ: 'ji', ず: 'zu', ぜ: 'ze', ぞ: 'zo',
  だ: 'da', ぢ: 'ji', づ: 'zu', で: 'de', ど: 'do',
  ば: 'ba', び: 'bi', ぶ: 'bu', べ: 'be', ぼ: 'bo',
  ぱ: 'pa', ぴ: 'pi', ぷ: 'pu', ぺ: 'pe', ぽ: 'po',
  ぁ: 'a', ぃ: 'i', ぅ: 'u', ぇ: 'e', ぉ: 'o',
  ゃ: 'ya', ゅ: 'yu', ょ: 'yo', ゎ: 'wa', ヴ: 'vu',
};

function katakanaToHiragana(str: string): string {
  let res = '';
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code >= 0x30a1 && code <= 0x30f6) {
      res += String.fromCharCode(code - 0x60);
    } else {
      res += str[i];
    }
  }
  return res;
}

/**
 * Converts Hiragana and Katakana spans into Hepburn Romaji while keeping non-Kana text intact.
 * Used for instant Kana-only previews and as a post-annotation safeguard if any Kana leaks into pronunciation.
 */
export function romanizeJapaneseKanaLine(text: string): string {
  const trimmed = text.trim();
  if (!trimmed || !JAPANESE_KANA_REGEX.test(trimmed)) return '';

  const hira = katakanaToHiragana(trimmed);
  let out = '';
  let geminate = false;

  for (let i = 0; i < hira.length; i++) {
    const ch = hira[i];
    if (ch === 'っ') {
      geminate = true;
      continue;
    }
    if (ch === 'ー') {
      const lastVowel = out.match(/[aeiou]$/)?.[0];
      if (lastVowel) out += lastVowel;
      continue;
    }

    const pair = hira.slice(i, i + 2);
    let romaji: string | undefined;
    if (pair.length === 2 && KANA_DIGRAPHS[pair]) {
      romaji = KANA_DIGRAPHS[pair];
      i += 1;
    } else if (KANA_SINGLES[ch]) {
      romaji = KANA_SINGLES[ch];
    }

    if (romaji !== undefined) {
      if (geminate) {
        if (romaji.startsWith('ch')) {
          out += 't';
        } else if (/^[bcdfghjklmnpqrstvwxyz]/.test(romaji)) {
          out += romaji[0];
        }
        geminate = false;
      }
      out += romaji;
    } else {
      geminate = false;
      out += ch;
    }
  }

  return out.replace(/\s+/g, ' ').trim();
}

/**
 * Pre-fills instant (<1ms) local pronunciation while Gemini annotates:
 * - Mandarin Chinese -> tone-marked Pinyin via pinyin-pro
 * - Cantonese -> holds clean native text until Gemini supplies Jyutping (never flashes wrong Mandarin Pinyin!)
 * - Korean -> instant Revised Romanization via Unicode Hangul decomposition
 * - Japanese -> instant Hepburn Romaji for Kana-only lines (Kanji+Kana waits for Gemini)
 * - Vietnamese / English -> clean empty pronunciation
 */
export function buildInstantPronunciationMap(
  lines: LrcLine[],
  meta?: LanguageDetectionMeta
): {
  profile: LyricsLanguageProfile;
  detectedLanguage: string;
  pronunciationSystem: string;
  byIndex: string[];
} {
  const profile = detectLyricsLanguageProfile(lines, meta);

  if (profile === 'zh-mandarin') {
    return {
      profile,
      detectedLanguage: 'Mandarin Chinese',
      pronunciationSystem: 'Tone-marked Pinyin',
      byIndex: lines.map((line) => generateLocalPinyinLine(line.original)),
    };
  }

  if (profile === 'zh-cantonese') {
    return {
      profile,
      detectedLanguage: 'Cantonese',
      pronunciationSystem: 'Jyutping',
      byIndex: lines.map(() => ''),
    };
  }

  if (profile === 'ko') {
    return {
      profile,
      detectedLanguage: 'Korean',
      pronunciationSystem: 'Revised Romanization',
      byIndex: lines.map((line) => romanizeKoreanLine(line.original)),
    };
  }

  if (profile === 'ja') {
    return {
      profile,
      detectedLanguage: 'Japanese',
      pronunciationSystem: 'Hepburn Romaji',
      byIndex: lines.map((line) =>
        HANZI_REGEX.test(line.original) ? '' : romanizeJapaneseKanaLine(line.original)
      ),
    };
  }

  if (profile === 'vi') {
    return {
      profile,
      detectedLanguage: 'Vietnamese',
      pronunciationSystem: 'None',
      byIndex: lines.map(() => ''),
    };
  }

  if (profile === 'en') {
    return {
      profile,
      detectedLanguage: 'English',
      pronunciationSystem: 'None',
      byIndex: lines.map(() => ''),
    };
  }

  return {
    profile,
    detectedLanguage: 'Annotating...',
    pronunciationSystem: 'Pending',
    byIndex: lines.map((line) => {
      if (KOREAN_HANGUL_REGEX.test(line.original)) return romanizeKoreanLine(line.original);
      if (HANZI_REGEX.test(line.original) && !JAPANESE_KANA_REGEX.test(line.original)) {
        return isCantoneseLanguageHint(meta?.detectedLanguage, meta?.pronunciationSystem, meta?.title, meta?.artist)
          ? ''
          : generateLocalPinyinLine(line.original);
      }
      return '';
    }),
  };
}

/**
 * Post-annotation 5-language pronunciation safeguard:
 * - Pure Latin-script lines (Vietnamese, English, etc.): ALWAYS returns "" (no ugly pseudo-IPA clutter).
 * - Cantonese: preserves Jyutping verbatim.
 * - Mandarin: guarantees accurate tone-marked Pinyin via pinyin-pro fallback.
 * - Korean: guarantees Revised Romanization via Unicode Hangul fallback if blank or Hangul leaked back.
 * - Japanese: converts any leaked Hiragana/Katakana to Hepburn Romaji and falls back on Kana-only lines.
 */
export function ensureReliablePronunciation(
  original: string,
  modelPronunciation: string | undefined,
  fallbackLocal?: string,
  options?: { detectedLanguage?: string; pronunciationSystem?: string; title?: string; artist?: string }
): string {
  const orig = (original ?? '').trim();
  if (!orig) return '';

  // Pure Latin-script lines (Vietnamese, English, Spanish, French, etc.) never need phonetic re-spelling
  if (!NON_LATIN_SCRIPT_REGEX.test(orig)) {
    return '';
  }

  let candidate = (modelPronunciation ?? '').trim();

  // Korean safeguard
  if (KOREAN_HANGUL_REGEX.test(orig)) {
    if (!candidate || KOREAN_HANGUL_REGEX.test(candidate) || !/[a-zA-Z]/.test(candidate)) {
      return fallbackLocal || romanizeKoreanLine(orig);
    }
    return candidate;
  }

  // Japanese safeguard
  if (JAPANESE_KANA_REGEX.test(orig)) {
    if (!candidate || !/[a-zA-Z]/.test(candidate)) {
      if (!HANZI_REGEX.test(orig)) {
        return fallbackLocal || romanizeJapaneseKanaLine(orig);
      }
      return candidate ? romanizeJapaneseKanaLine(candidate) : '';
    }
    // If Gemini left stray Hiragana/Katakana inside an otherwise Romanized string, convert those Kana spans cleanly
    if (JAPANESE_KANA_REGEX.test(candidate)) {
      candidate = romanizeJapaneseKanaLine(candidate);
    }
    return candidate;
  }

  // Cantonese safeguard
  const isCantonese =
    isCantoneseLanguageHint(
      options?.detectedLanguage,
      options?.pronunciationSystem,
      options?.title,
      options?.artist
    ) || JYUTPING_PATTERN_REGEX.test(candidate);

  if (isCantonese && candidate && !HANZI_REGEX.test(candidate) && /[a-zA-Z]/.test(candidate)) {
    return candidate;
  }

  // Mandarin Chinese safeguard
  const localPinyin = fallbackLocal || generateLocalPinyinLine(orig);
  if (localPinyin) {
    if (!candidate || HANZI_REGEX.test(candidate) || !/[a-zA-Z]/.test(candidate)) {
      return localPinyin;
    }
    if (/[ơưđăêôƠƯĐĂÊÔ]/.test(candidate)) {
      return localPinyin;
    }
    if (!PINYIN_TONE_REGEX.test(candidate)) {
      return localPinyin;
    }
    return candidate;
  }

  return candidate;
}

// ============================================================================
// Instant Reversible Karaoke Sing-Along Formatter (Client-Side Render Projection)
// ============================================================================

const ENGLISH_SKIP_HYPHEN_WORDS = new Set([
  'the', 'and', 'for', 'you', 'your', 'that', 'this', 'with', 'have', 'from', 'they', 'will',
  'what', 'when', 'where', 'there', 'their', 'about', 'would', 'could', 'should', 'never',
  'always', 'baby', 'yeah', 'love', 'heart', 'night', 'light', 'time', 'know', 'feel', 'need',
  'want', 'stay', 'away', 'down', 'back', 'just', 'like', 'more', 'only', 'make', 'take',
  'come', 'over', 'into', 'here', 'still', 'again', 'tonight', 'forever', 'everything', 'nothing',
  'someone', 'something', 'without', 'through', 'before', 'after', 'around', 'because', 'maybe',
  'sorry', 'please', 'dream', 'dreams', 'world', 'story', 'memory', 'smile', 'eyes', 'hands',
  'don', 'can', 'won', 'let', 'get', 'got', 'see', 'say', 'one', 'two', 'all', 'out', 'now',
]);

function hyphenateJapaneseWord(word: string): string {
  if (word.length <= 3 || word.includes('-') || ENGLISH_SKIP_HYPHEN_WORDS.has(word.toLowerCase())) {
    return word;
  }
  // Expand Hepburn macrons into singable double vowels first
  const expanded = word
    .replace(/ā/g, 'aa')
    .replace(/ī/g, 'ii')
    .replace(/ū/g, 'uu')
    .replace(/ē/g, 'ee')
    .replace(/ō/g, 'oo')
    .replace(/Ā/g, 'Aa')
    .replace(/Ī/g, 'Ii')
    .replace(/Ū/g, 'Uu')
    .replace(/Ē/g, 'Ee')
    .replace(/Ō/g, 'Oo');

  // Split into mora chunks: optional consonant cluster + vowel(s) + coda 'n' before consonant
  const morae = expanded.match(/(?:sh|ch|ts|[bcdfghjklmnpqrstvwxyz])?[aeiou]+(?:n(?![aeiouy]))?|[^aeiou]+/gi);
  if (!morae || morae.length <= 1) return expanded;
  return morae.join('-');
}

function hyphenateKoreanWord(word: string): string {
  if (word.length <= 4 || word.includes('-') || ENGLISH_SKIP_HYPHEN_WORDS.has(word.toLowerCase())) {
    return word;
  }
  const chunks = word.match(
    /(?:kk|tt|pp|ss|jj|ch|ng|[bcdfghjklmnpqrstvwxyz])?(?:yae|yeo|wae|ae|eo|ye|wa|oe|yo|wo|we|wi|yu|eu|ui|[aeiou])(?:ng(?![aeiou])|[klmnpt](?![aeiou]))?/gi
  );
  if (!chunks || chunks.length <= 1) return word;
  const joined = chunks.join('');
  if (joined.length !== word.length) return word;
  return chunks.join('-');
}

/**
 * Transforms canonical Standard pronunciation into easy-to-sing Karaoke Latin syllables
 * on the fly (zero API calls, reversible at any time without mutating cached data).
 */
export function formatPronunciationForStyle(
  text: string,
  style: PronunciationStyle | undefined,
  languageHint?: string
): string {
  const trimmed = (text ?? '').trim();
  if (!trimmed || style !== 'karaoke') return trimmed;

  const hint = (languageHint ?? '').toLowerCase();

  // 1. Cantonese Jyutping: strip tone digits 1-6 and space syllables with crisp rhythmic middots
  if (
    /cantonese|jyutping|yue/.test(hint) ||
    JYUTPING_PATTERN_REGEX.test(trimmed)
  ) {
    const tokens = trimmed
      .replace(/([a-zA-Z]{1,6})[1-6]\b/g, '$1')
      .split(/\s+/)
      .filter(Boolean);
    return tokens.join(' · ');
  }

  // 2. Japanese Romaji (explicit hint): expand macrons and hyphenate morae while preserving inline English words
  if (/japanese|romaji|hepburn/.test(hint)) {
    return trimmed
      .split(/(\s+)/)
      .map((part) => (/^[a-zA-ZāīūēōĀĪŪĒŌ]+$/.test(part) ? hyphenateJapaneseWord(part) : part))
      .join('');
  }

  // 3. Korean Revised Romanization (explicit hint): hyphenate syllables cleanly while preserving inline English words
  if (/korean|romanization|hangul/.test(hint)) {
    return trimmed
      .split(/(\s+)/)
      .map((part) => (/^[a-zA-Z]+$/.test(part) ? hyphenateKoreanWord(part) : part))
      .join('');
  }

  // 4. Mandarin Pinyin: strip tone diacritics for unobstructed singing and join syllables with rhythmic middots
  if (
    /mandarin|chinese|pinyin/.test(hint) ||
    PINYIN_TONE_REGEX.test(trimmed)
  ) {
    const plain = trimmed
      .replace(/[ǖǘǚǜü]/g, 'u')
      .replace(/[ǕǗǙǛÜ]/g, 'U')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    const tokens = plain.split(/\s+/).filter(Boolean);
    return tokens.length >= 2 ? tokens.join(' · ') : plain;
  }

  // 5. Fallback for untagged Japanese macrons
  if (/[āīūēōĀĪŪĒŌ]/.test(trimmed)) {
    return trimmed
      .split(/(\s+)/)
      .map((part) => (/^[a-zA-ZāīūēōĀĪŪĒŌ]+$/.test(part) ? hyphenateJapaneseWord(part) : part))
      .join('');
  }

  return trimmed;
}
