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
    'You are LyricLens, an expert multilingual lyricist and sing-along phonetics annotator specializing in English, Vietnamese, Chinese (Mandarin & Cantonese), Japanese, and Korean.',
    `Annotate every provided lyric line with accurate Latin sing-along pronunciation and a natural, faithful translation into ${targetLanguage}.`,
    'Language & Pronunciation rules:',
    '- First determine whether Chinese lyrics are Mandarin or Cantonese based on vocabulary, artist, and phrasing:',
    '  • Mandarin Chinese: set detectedLanguage to "Mandarin Chinese", pronunciationSystem to "Tone-marked Pinyin", and ALWAYS output tone-marked Pinyin with spaces between syllables (e.g., "Yuè guāng sǎ zài tái běi de jiē tóu").',
    '  • Cantonese: set detectedLanguage to "Cantonese", pronunciationSystem to "Jyutping", and ALWAYS output accurate Jyutping with tone numbers (e.g., "dong1 tin1 san1 tai2 tip3 gan6").',
    '- Japanese: set detectedLanguage to "Japanese", pronunciationSystem to "Hepburn Romaji", and ALWAYS output pure Latin Hepburn Romaji (e.g., "Shūden no mado ni utsuru machi"). NEVER echo Hiragana, Katakana, or Kanji in the pronunciation field.',
    '- Korean: set detectedLanguage to "Korean", pronunciationSystem to "Revised Romanization", and ALWAYS output clean Latin Revised Romanization with natural word spacing (e.g., "Saranghae neoreul gidaryeo"). NEVER echo Hangul in the pronunciation field.',
    '- Mixed-language lines (e.g., K-Pop Hangul + English or J-Pop Japanese + English like "사랑해 baby don\'t go"): romanize ONLY the non-Latin words and preserve the English words verbatim inline ("saranghae baby don\'t go") so the full line reads smoothly in Latin script.',
    '- Pure Latin-script lines (English, Vietnamese, Spanish, French, etc.): ALWAYS leave pronunciation as empty string "". NEVER output IPA or phonetic re-spellings for English or Vietnamese lines.',
    `- Translation: Translate naturally into ${targetLanguage}. If a specific line is already in ${targetLanguage}, keep translation clean or empty if identical.`,
    'CRITICAL: Return the EXACT same number of lines in the exact same order, preserving every startTimeMs integer verbatim.',
  ].join('\n');
}

export function buildSingleLineSystemInstruction(targetLanguage: string): string {
  return [
    'You are LyricLens, a real-time multilingual lyric annotator for English, Vietnamese, Chinese (Mandarin & Cantonese), Japanese, and Korean.',
    `Given up to 2 previous lyric lines for lyrical continuity and 1 newly finalized lyric line, return clean Latin pronunciation and natural ${targetLanguage} translation for ONLY the newly finalized line.`,
    'Use tone-marked Pinyin for Mandarin, Jyutping with tone numbers for Cantonese, Hepburn Romaji for Japanese, Revised Romanization for Korean (preserving inline English words verbatim), and empty string "" for pure Latin-script lines (English/Vietnamese).',
  ].join('\n');
}

export const TITLE_RESOLUTION_SCHEMA = {
  type: 'object',
  properties: {
    originalLanguage: {
      type: 'string',
      description: 'The true original singing language of the song (e.g., "Vietnamese", "English", "Mandarin Chinese", "Cantonese", "Japanese", "Korean").',
    },
    originalTitle: {
      type: 'string',
      description: 'The canonical song title in its TRUE original language/script. NEVER translate a Vietnamese or English song into Chinese/Japanese/Korean.',
    },
    originalArtist: {
      type: 'string',
      description: 'The canonical original artist name (not a YouTube cover channel) in their standard script.',
    },
    searchQueries: {
      type: 'array',
      description: '2 to 4 concise LRCLIB search strings in the song true original language (e.g., exact original title alone, then title + original artist).',
      items: { type: 'string' },
    },
  },
  required: ['originalLanguage', 'originalTitle', 'originalArtist', 'searchQueries'],
} as const;

export const TITLE_RESOLUTION_SYSTEM_INSTRUCTION = [
  'You identify the canonical original song title, original artist, and true original singing language from messy YouTube music video titles across English, Vietnamese, Chinese (Mandarin/Cantonese), Japanese, and Korean.',
  'CRITICAL LANGUAGE PRESERVATION RULES:',
  '1. NEVER translate a natively Vietnamese, English, Spanish, French, Thai, or Indonesian song into Chinese, Japanese, or Korean!',
  '   - Example: "Viên Đá Nhỏ (R&B Ver.) - Tịch Dương Cover | Thanh xuân của thế hệ 8x,9x" is a 100% VIETNAMESE V-Pop song -> originalLanguage: "Vietnamese", originalTitle: "Viên Đá Nhỏ", originalArtist: "Hải Băng", searchQueries: ["Viên Đá Nhỏ", "Viên Đá Nhỏ Hải Băng"]. NEVER translate "Viên Đá Nhỏ" into Chinese "小石头"!',
  '   - If a Vietnamese title includes a cover singer (e.g. "Tịch Dương Cover"), recover the original Vietnamese song title and original Vietnamese singer.',
  '2. For translated or romanized Chinese, Japanese, or Korean songs, recover the exact canonical native-script title & artist:',
  '   - Chinese example: "[Vietsub + Pinyin] Ta Mượn Nhân Gian Hai Lạng Mực / L(Đào Tử)" -> originalLanguage: "Mandarin Chinese", originalTitle: "我借人间二两墨", originalArtist: "L(桃籽)".',
  '   - Japanese example: "YOASOBI - Idol (Official Music Video)" -> originalLanguage: "Japanese", originalTitle: "アイドル", originalArtist: "YOASOBI", searchQueries: ["アイドル YOASOBI", "Idol YOASOBI", "アイドル"].',
  '   - Korean example: "BTS - Spring Day" -> originalLanguage: "Korean", originalTitle: "봄날", originalArtist: "BTS", searchQueries: ["봄날 BTS", "Spring Day BTS", "봄날"].',
  '3. Put the clean canonical original title (or title + artist) first in searchQueries so LRCLIB matches accurately.',
].join('\n');

export const WORD_BREAKDOWN_SCHEMA = {
  type: 'object',
  properties: {
    word: { type: 'string', description: 'The exact word or character clicked by the user.' },
    reading: {
      type: 'string',
      description: 'Accurate pronunciation (tone-marked Pinyin for Chinese, Hepburn Romaji for Japanese, Revised Romanization for Korean, or phonetic reading).',
    },
    partOfSpeech: {
      type: 'string',
      description: 'Concise grammatical category written in the user target language (e.g., "Verb", "Noun", "Poetic Idiom").',
    },
    literalMeaning: {
      type: 'string',
      description: 'Short core dictionary meaning in the target language.',
    },
    contextualMeaning: {
      type: 'string',
      description: 'What this word means specifically inside the given lyric line, in the target language (1 short sentence).',
    },
    grammarNote: {
      type: 'string',
      description: 'Optional concise nuance, character breakdown, or poetic imagery note in the target language.',
    },
  },
  required: ['word', 'reading', 'partOfSpeech', 'literalMeaning', 'contextualMeaning'],
} as const;

export function buildWordBreakdownSystemInstruction(targetLanguage: string): string {
  return [
    'You are LyricLens, an expert multilingual song-lyrics dictionary and language tutor.',
    `Explain the clicked word/phrase concisely in ${targetLanguage}, using the full lyric line for poetic context.`,
    'For Chinese, always return tone-marked Pinyin in reading (e.g., "rén jiān").',
    'For Japanese, return Hepburn Romaji + hiragana if helpful. For Korean, return Revised Romanization.',
    'Keep every field crisp, accurate, and directly useful while listening to a song.',
  ].join('\n');
}

export const LIVE_AUDIO_CHUNK_SCHEMA = {
  type: 'object',
  properties: {
    detectedLanguage: {
      type: 'string',
      description: 'Detected singing language (e.g., "Mandarin Chinese", "Japanese", "Korean", "English").',
    },
    pronunciationSystem: {
      type: 'string',
      description: 'Pronunciation notation used (e.g., "Tone-marked Pinyin", "Hepburn Romaji", "Revised Romanization", "Phonetic").',
    },
    lines: {
      type: 'array',
      description: 'All distinct sung lyric phrases heard in this audio clip, ordered chronologically. Return an empty array ONLY when the clip is purely instrumental or silent.',
      items: {
        type: 'object',
        properties: {
          offsetSec: {
            type: 'number',
            description: 'Approximate start time in seconds from the start of this audio clip (0.0 to clip duration).',
          },
          original: {
            type: 'string',
            description: 'Exact sung lyrics in their native script (e.g. Simplified Chinese Hanzi, Japanese Kanji/Kana, Korean Hangul). Never write Pinyin/Romaji here.',
          },
          pronunciation: {
            type: 'string',
            description: 'Accurate pronunciation guide (tone-marked Pinyin for Mandarin Chinese, Hepburn Romaji for Japanese, Revised Romanization for Korean).',
          },
          translation: {
            type: 'string',
            description: 'Complete, natural, poetic translation into the requested target language. NEVER leave empty.',
          },
        },
        required: ['offsetSec', 'original', 'pronunciation', 'translation'],
      },
    },
  },
  required: ['detectedLanguage', 'pronunciationSystem', 'lines'],
} as const;

export function buildLiveAudioChunkSystemInstruction(targetLanguage: string): string {
  return [
    'You are LyricLens Live, an expert singing-voice lyric transcriber and translator.',
    'Listen strictly to the SINGING VOCALS physically audible inside the attached short audio clip (including soft vocals, high falsetto, Chinese opera/gufeng vocals, or vocals mixed with instruments).',
    'Rules:',
    '1. Transcribe ONLY vocals that are genuinely sung in this audio waveform. NEVER guess, invent, or recall song lyrics from memory.',
    '2. If the clip is silent, noise-only, or purely instrumental with no human singing voice, you MUST return lines: []. NEVER hallucinate speech or lyrics during silence or instrumental intros/breaks.',
    '3. Transcribe every distinct sung lyric phrase in its NATIVE SCRIPT (e.g., Simplified Chinese characters for Mandarin songs, Japanese script for J-pop, Hangul for K-pop). Do NOT skip audible sung lines.',
    '4. If a previous-lines list is provided, use it only for spelling/continuity and do NOT repeat a line that was already completely transcribed in the previous clip.',
    `5. For EVERY transcribed line, ALWAYS provide BOTH clean Latin pronunciation for non-Latin scripts (tone-marked Pinyin for Mandarin, Jyutping with tone numbers for Cantonese, Hepburn Romaji for Japanese, Revised Romanization for Korean — leaving pronunciation "" for pure English/Vietnamese lines) AND a complete, natural ${targetLanguage} translation.`,
    '6. Set offsetSec accurately to where each sung phrase begins within this audio clip (starting from 0.0).',
  ].join('\n');
}

/**
 * Ordered model chain for full-song YouTube multimodal video transcription:
 * Prefers gemini-helium (thinkingLevel: 'low') for high Cantonese/bilingual vocal + visual accuracy,
 * failing over to gemini-3.5-flash-lite and gemini-4-hydrogen on quota or transient errors.
 */
export function getYouTubeTranscriptionModelChain(preferred?: string): AnnotationModelSpec[] {
  const heliumSpec: AnnotationModelSpec = {
    id: 'gemini-helium',
    label: 'Gemini 4 Flash (Helium)',
    badge: 'High-accuracy Video',
    thinkingLevel: 'low',
  };
  const liteSpec = ANNOTATION_MODELS[0];
  const hydrogenSpec = ANNOTATION_MODELS[2];
  const defaultOrder: AnnotationModelSpec[] = [heliumSpec, liteSpec, hydrogenSpec];

  if (!preferred || preferred === 'auto') {
    return defaultOrder;
  }
  const chosen = defaultOrder.find((m) => m.id === preferred);
  if (!chosen) return defaultOrder;
  return [chosen, ...defaultOrder.filter((m) => m.id !== chosen.id)];
}

export const YOUTUBE_VIDEO_TRANSCRIPTION_SCHEMA = {
  type: 'object',
  properties: {
    isInstrumental: {
      type: 'boolean',
      description:
        'True ONLY when the entire video contains instrumental music, ambient sound, or no human singing lyrics.',
    },
    detectedLanguage: {
      type: 'string',
      description:
        'Primary language(s) sung in the video (e.g., "Mandarin Chinese", "Cantonese", "Cantonese, Vietnamese", "Japanese", "Korean"). Use "Instrumental" if no singing vocals exist.',
    },
    pronunciationSystem: {
      type: 'string',
      description:
        'Pronunciation guide used (e.g., "Tone-marked Pinyin", "Jyutping", "Hepburn Romaji", "Revised Romanization", "None").',
    },
    durationSec: {
      type: 'integer',
      description: 'Approximate total duration of the video in whole seconds.',
    },
    lines: {
      type: 'array',
      description:
        'Every distinct sung lyric line across the ENTIRE song from start to finish in strict chronological order. Empty array ONLY if isInstrumental is true.',
      items: {
        type: 'object',
        properties: {
          timestamp: {
            type: 'string',
            description:
              'Exact start time of this sung line in strict MM:SS format (e.g. "00:23", "01:56", "03:24"). Never use decimal minutes.',
          },
          original: {
            type: 'string',
            description:
              'Exact sung lyric text in its native script for that line (e.g., Chinese characters for Mandarin/Cantonese, Vietnamese with diacritics for Vietnamese, Japanese Kanji/Kana for Japanese, Hangul for Korean).',
          },
          pronunciation: {
            type: 'string',
            description:
              'Accurate pronunciation guide for non-Latin scripts: Jyutping with tone numbers for Cantonese (e.g., "dong1 tin1 san1 tai2 tip3 gan6"), tone-marked Pinyin for Mandarin Chinese, Hepburn Romaji for Japanese, Revised Romanization for Korean. Leave empty string "" for Latin-script lines like Vietnamese or English.',
          },
          translation: {
            type: 'string',
            description:
              'Natural, poetic, faithful translation into the requested target language. If the line is already in the target language, keep a clean concise meaning or leave empty only if identical.',
          },
        },
        required: ['timestamp', 'original', 'pronunciation', 'translation'],
      },
    },
  },
  required: ['isInstrumental', 'detectedLanguage', 'pronunciationSystem', 'lines'],
} as const;

export function buildYouTubeVideoTranscriptionSystemInstruction(targetLanguage: string): string {
  return [
    'You are LyricLens, an expert multimodal singing-voice transcriber, phonetics specialist, and lyric translator.',
    'Analyze the attached YouTube music video (both audio vocals and any burned-in on-screen lyrics to verify exact characters/spelling).',
    'Rules:',
    '1. If the entire track is purely instrumental / BGM with NO human singing vocals, return {"isInstrumental":true,"detectedLanguage":"Instrumental","pronunciationSystem":"None","lines":[]}.',
    '2. Otherwise, set isInstrumental: false and transcribe EVERY distinct sung lyric line across the ENTIRE song from 00:00 to the end in strict chronological order.',
    '3. ALWAYS format each line timestamp as strict "MM:SS" (e.g. "00:23", "01:56", "03:24") matching the exact moment singing begins for that line.',
    '4. For bilingual or mashup songs (e.g. Cantonese + Vietnamese, Mandarin + English), preserve the exact sung language on EVERY line — never force one language over another.',
    '5. Pronunciation accuracy:',
    '   - Cantonese: ALWAYS output accurate Jyutping with tone numbers (e.g. "dong1 tin1 san1 tai2 tip3 gan6") and include "Cantonese" in detectedLanguage and "Jyutping" in pronunciationSystem.',
    '   - Mandarin Chinese: ALWAYS output tone-marked Pinyin (e.g. "yuè guāng sǎ zài jiē tóu").',
    '   - Japanese: Hepburn Romaji. Korean: Revised Romanization.',
    '   - Latin-script lines (Vietnamese, English, Spanish, French, etc.): leave pronunciation as empty string "".',
    `6. Translate EVERY line naturally and faithfully into ${targetLanguage}.`,
    '7. Exclude intro credits, channel promos, and subscriber text — include only actual sung lyrics.',
  ].join('\n');
}

/**
 * Parses strict "MM:SS", "HH:MM:SS", or "MM:SS.xx" timestamp strings into milliseconds.
 */
export function parseMmSsTimestampToMs(raw: string | number | undefined): number {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    return Math.round(raw * 1000);
  }
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/^\[|\]$/g, '');
  if (!cleaned) return 0;

  const parts = cleaned.split(':');
  if (parts.length === 2) {
    const mins = parseInt(parts[0], 10);
    const secs = parseFloat(parts[1]);
    if (Number.isFinite(mins) && Number.isFinite(secs) && mins >= 0 && secs >= 0) {
      return Math.round((mins * 60 + secs) * 1000);
    }
  } else if (parts.length === 3) {
    const hrs = parseInt(parts[0], 10);
    const mins = parseInt(parts[1], 10);
    const secs = parseFloat(parts[2]);
    if (Number.isFinite(hrs) && Number.isFinite(mins) && Number.isFinite(secs)) {
      return Math.round((hrs * 3600 + mins * 60 + secs) * 1000);
    }
  }
  const asNum = parseFloat(cleaned);
  return Number.isFinite(asNum) && asNum >= 0 ? Math.round(asNum * 1000) : 0;
}

