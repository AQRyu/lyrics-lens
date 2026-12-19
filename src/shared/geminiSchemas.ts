export interface AnnotationModelSpec {
  id: 'gemini-3.5-flash-lite' | 'gemini-helium' | 'gemini-4-hydrogen';
  label: string;
  badge: string;
  thinkingLevel: 'minimal' | 'low';
}

/**
 * Current Gemini text models available for lyrics annotation & translation,
 * ordered fastest-first for smart auto-failover across separate quota pools.
 */
export const ANNOTATION_MODELS: readonly AnnotationModelSpec[] = [
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash Lite',
    badge: 'Fastest (~1–2s)',
    thinkingLevel: 'minimal',
  },
  {
    id: 'gemini-helium',
    label: 'Gemini 4 Flash (Helium)',
    badge: 'Balanced Flash',
    thinkingLevel: 'minimal',
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    badge: 'High-precision',
    thinkingLevel: 'low',
  },
] as const;

export type AnnotationModelId = AnnotationModelSpec['id'];
export type AnnotationModelPreference = 'auto' | AnnotationModelId;

export const ANNOTATION_MODEL: AnnotationModelId = 'gemini-3.5-flash-lite';
export const LIVE_TRANSCRIPTION_MODEL = 'gemini-3.5-transcribe-live';

/**
 * Returns the ordered failover chain of models to try.
 * - 'auto': tries all models fastest-first (gemini-3.5-flash-lite -> gemini-helium -> gemini-4-hydrogen)
 * - explicit model id: tries the chosen model first, then fails over to the remaining models on 429/5xx
 */
export function getModelChain(preferred?: string): AnnotationModelSpec[] {
  if (!preferred || preferred === 'auto') {
    return [...ANNOTATION_MODELS];
  }
  const chosen = ANNOTATION_MODELS.find((m) => m.id === preferred);
  if (!chosen) {
    return [...ANNOTATION_MODELS];
  }
  return [chosen, ...ANNOTATION_MODELS.filter((m) => m.id !== chosen.id)];
}

/** Reconnect slightly before Gemini Live's 10-minute WebSocket session ceiling (9m 15s) */
export const LIVE_SESSION_ROLLOVER_MS = 9 * 60 * 1000 + 15 * 1000;

export const BATCH_ANNOTATION_SCHEMA = {
  type: 'object',
  properties: {
    detectedLanguage: {
      type: 'string',
      description: 'Primary language of the song lyrics (e.g., "Mandarin Chinese", "Japanese", "Korean", "Spanish").',
    },
    pronunciationSystem: {
      type: 'string',
      description: 'Pronunciation notation used (e.g., "Tone-marked Pinyin", "Hepburn Romaji", "Revised Romanization", "IPA / Phonetic").',
    },
    lines: {
      type: 'array',
      description: 'Annotated lyric lines in the exact same order and count as the input.',
      items: {
        type: 'object',
        properties: {
          startTimeMs: {
            type: 'integer',
            description: 'Exact original startTimeMs copied unchanged from input.',
          },
          original: {
            type: 'string',
            description: 'Exact original lyric line text.',
          },
          pronunciation: {
            type: 'string',
            description: 'Accurate pronunciation guide (tone-marked Pinyin for Chinese, Hepburn Romaji for Japanese, Revised Romanization for Korean, or phonetic guide). Always populate for non-Latin scripts even when targetLanguage is the same language.',
          },
          translation: {
            type: 'string',
            description: 'Natural, poetic yet faithful translation into the requested target language.',
          },
        },
        required: ['startTimeMs', 'original', 'pronunciation', 'translation'],
      },
    },
  },
  required: ['detectedLanguage', 'pronunciationSystem', 'lines'],
} as const;

export const SINGLE_LINE_ANNOTATION_SCHEMA = {
  type: 'object',
  properties: {
    detectedLanguage: {
      type: 'string',
      description: 'Detected language of the lyric line.',
    },
    pronunciationSystem: {
      type: 'string',
      description: 'Pronunciation notation used (e.g., "Tone-marked Pinyin", "Hepburn Romaji", "Revised Romanization").',
    },
    pronunciation: {
      type: 'string',
      description: 'Pronunciation guide for the target lyric line.',
    },
    translation: {
      type: 'string',
      description: 'Natural translation of the target lyric line into the requested target language, consistent with the preceding context.',
    },
  },
  required: ['detectedLanguage', 'pronunciationSystem', 'pronunciation', 'translation'],
} as const;

export function buildBatchSystemInstruction(targetLanguage: string): string {
  return [
    'You are LyricLens, an expert multilingual lyricist and phonetics annotator.',
    `Annotate every provided lyric line with accurate pronunciation and a natural, singable yet faithful translation into ${targetLanguage}.`,
    'Pronunciation rules:',
    '- Mandarin Chinese: ALWAYS provide tone-marked Pinyin with proper spacing (e.g., "Yuè guāng sǎ zài tái běi de jiē tóu"), even if the target translation language is also Chinese.',
    '- Cantonese: Jyutping with tone numbers.',
    '- Japanese: ALWAYS provide Hepburn Romaji with macrons where appropriate (e.g., "Shūden no mado ni utsuru machi"), even if target language is Japanese.',
    '- Korean: ALWAYS provide Revised Romanization of Korean with natural syllable hyphenation/spacing.',
    '- Other non-Latin scripts: Standard readable romanization.',
    '- Latin-script songs: Provide concise phonetic pronunciation if different from target language, otherwise keep clean and readable.',
    'CRITICAL: Return the EXACT same number of lines in the exact same order, preserving every startTimeMs integer verbatim.',
  ].join('\n');
}

export function buildSingleLineSystemInstruction(targetLanguage: string): string {
  return [
    'You are LyricLens, a real-time multilingual lyric annotator.',
    `Given up to 2 previous lyric lines for lyrical continuity and 1 newly finalized lyric line, return the pronunciation and natural ${targetLanguage} translation for ONLY the newly finalized line.`,
    'Use tone-marked Pinyin for Mandarin Chinese, Hepburn Romaji for Japanese, Revised Romanization for Korean, or clear romanization for other non-Latin scripts.',
  ].join('\n');
}

export const TITLE_RESOLUTION_SCHEMA = {
  type: 'object',
  properties: {
    originalTitle: {
      type: 'string',
      description: 'The canonical song title in its original language/script (e.g., Simplified Chinese for Mandopop, Japanese kanji/kana for J-pop, Hangul for K-pop).',
    },
    originalArtist: {
      type: 'string',
      description: 'The primary artist name in their canonical script.',
    },
    searchQueries: {
      type: 'array',
      description: '2 to 4 concise LRCLIB search strings ordered from most likely to match (e.g., exact Simplified Chinese title alone, then title + artist).',
      items: { type: 'string' },
    },
  },
  required: ['originalTitle', 'originalArtist', 'searchQueries'],
} as const;

export const TITLE_RESOLUTION_SYSTEM_INSTRUCTION = [
  'You identify the canonical original song title and artist from messy or translated YouTube music video titles (such as Vietsub, Engsub, Pinyin, Romaji, fan-translated uploads).',
  'For Chinese songs translated into Vietnamese/English (e.g. "[Vietsub + Pinyin] Ta Mượn Nhân Gian Hai Lạng Mực / L(Đào Tử)"), recover the exact Simplified Chinese song title (e.g. "我借人间二两墨") and artist ("L(桃籽)").',
  'Always put the clean Simplified Chinese / native script title alone as the first searchQueries item so LRCLIB search matches accurately.',
].join('\n');

