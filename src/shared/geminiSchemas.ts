export const ANNOTATION_MODEL = 'gemini-4-hydrogen';
export const LIVE_TRANSCRIPTION_MODEL = 'gemini-3.5-transcribe-live';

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
            description: 'Accurate pronunciation guide (tone-marked Pinyin for Chinese, Hepburn Romaji for Japanese, Revised Romanization for Korean, or phonetic guide). Empty string if already in Latin script matching target language.',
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
    '- Mandarin Chinese: Tone-marked Pinyin with proper spacing (e.g., "Yuè guāng sǎ zài tái běi de jiē tóu").',
    '- Cantonese: Jyutping with tone numbers.',
    '- Japanese: Hepburn Romaji with macrons where appropriate (e.g., "Shūden no mado ni utsuru machi").',
    '- Korean: Revised Romanization of Korean with natural syllable hyphenation/spacing.',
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
