export type PipelineMode = 'lrc' | 'live';
export type LyricsProvider = 'lrclib' | 'kugou' | 'netease' | 'youtube-ai' | 'custom';
export type OverlayViewMode = 'card' | 'subtitle';
export type PronunciationStyle = 'standard' | 'karaoke';
export type LyricTransitionStyle = 'glide' | 'focus' | 'classic';

export interface LiveDebugLogEntry {
  id: string;
  ts: number;
  level: 'info' | 'success' | 'warn' | 'error';
  stage: 'audio' | 'gemini' | 'lrc' | 'sync';
  message: string;
  detail?: string;
}

export interface WordBreakdown {
  word: string;
  reading: string;
  partOfSpeech: string;
  literalMeaning: string;
  contextualMeaning: string;
  grammarNote?: string;
}

export interface LrcLine {
  startTimeMs: number;
  original: string;
}

export interface AnnotatedLine {
  id: string;
  startTimeMs: number;
  original: string;
  pronunciation: string;
  translation: string;
  isFinal?: boolean;
}

export interface BatchAnnotationResponse {
  detectedLanguage: string;
  pronunciationSystem: string;
  usedModel?: string;
  lines: Array<{
    startTimeMs: number;
    original: string;
    pronunciation: string;
    translation: string;
  }>;
}

export interface YouTubeTranscriptionResponse {
  isInstrumental: boolean;
  detectedLanguage: string;
  pronunciationSystem: string;
  durationSec?: number;
  usedModel?: string;
  lines: Array<{
    startTimeMs: number;
    original: string;
    pronunciation: string;
    translation: string;
  }>;
}

export interface SingleLineAnnotationResponse {
  detectedLanguage: string;
  pronunciationSystem: string;
  pronunciation: string;
  translation: string;
  usedModel?: string;
}

export interface TrackDisplayLayers {
  showOriginal: boolean;
  showPronunciation: boolean;
  showTranslation: boolean;
}

export interface AnnotatedTrack {
  cacheKey: string;
  videoId: string;
  title: string;
  artist: string;
  source: PipelineMode;
  provider?: LyricsProvider;
  detectedLanguage: string;
  pronunciationSystem: string;
  targetLanguage: string;
  usedModel?: string;
  offsetMs?: number;
  displayLayers?: TrackDisplayLayers;
  lrclibId?: number;
  durationSec?: number;
  isTimingEstimated?: boolean;
  isInstrumental?: boolean;
  lines: AnnotatedLine[];
  cachedAt: number;
}

export interface LrclibTrack {
  id: number;
  trackName: string;
  artistName: string;
  albumName?: string;
  duration?: number;
  instrumental?: boolean;
  plainLyrics?: string | null;
  syncedLyrics?: string | null;
  provider?: LyricsProvider;
  /** Client/server computed ranking metadata for Match Switcher UI */
  isSynced?: boolean;
  hasNativeScript?: boolean;
  durationDeltaSec?: number;
  previewLine?: string;
  score?: number;
}

export interface OverlayPreferences {
  showOriginal: boolean;
  showPronunciation: boolean;
  showTranslation: boolean;
  targetLanguage: string;
  modelPreference?: string;
  autoFetchNewSongs?: boolean;
  lrclibOnly?: boolean;
  viewMode?: OverlayViewMode;
  pronunciationStyle?: PronunciationStyle;
  transitionStyle?: LyricTransitionStyle;
  calmHighlight?: boolean;
  fontScale?: number;
  opacity?: number;
  autoHideControls?: boolean;
  showLogs?: boolean;
  offsetMs: number;
  collapsed: boolean;
  position: {
    x: number;
    y: number;
  };
  size?: {
    width: number;
    bodyHeight: number;
    barWidth?: number;
  };
}

export type LiveSessionStatus =
  | 'idle'
  | 'connecting'
  | 'listening'
  | 'reconnecting'
  | 'error';

export interface LiveSessionState {
  status: LiveSessionStatus;
  interimText: string;
  sessionStartedAt: number | null;
  reconnectCount: number;
  error?: string;
}

export interface SampleTrack {
  id: string;
  title: string;
  nativeTitle: string;
  artist: string;
  language: string;
  pronunciationSystem: string;
  durationSec: number;
  bpm: number;
  backdropUrl: string;
  youtubeStyleTitle: string;
  lrcText: string;
  /** Pre-seeded chord progression (MIDI note numbers) for playable procedural WAV synthesis */
  chords: number[][];
}

export const TARGET_LANGUAGES = [
  'English',
  'Spanish',
  'French',
  'German',
  'Vietnamese',
  'Japanese',
  'Korean',
  'Chinese (Simplified)',
  'Portuguese',
] as const;

export const DEFAULT_OVERLAY_PREFS: OverlayPreferences = {
  showOriginal: true,
  showPronunciation: true,
  showTranslation: true,
  targetLanguage: 'English',
  modelPreference: 'auto',
  autoFetchNewSongs: false,
  lrclibOnly: false,
  viewMode: 'card',
  pronunciationStyle: 'standard',
  transitionStyle: 'glide',
  calmHighlight: true,
  fontScale: 1,
  opacity: 0.92,
  autoHideControls: true,
  showLogs: false,
  offsetMs: 0,
  collapsed: false,
  position: { x: 24, y: 24 },
};

/** Message contract between Chrome MV3 popup, background, offscreen, and content script */
export type ExtensionMessage =
  | { type: 'LYRICLENS_GET_STATE'; tabId?: number }
  | { type: 'LYRICLENS_GET_PLAYBACK_INFO' }
  | {
      type: 'LYRICLENS_START_LIVE';
      tabId?: number;
      targetLanguage: string;
      videoTimeMs?: number;
      trackTitle?: string;
    }
  | { type: 'LYRICLENS_STOP_LIVE'; tabId?: number }
  | {
      type: 'LYRICLENS_OFFSCREEN_START';
      streamId: string;
      apiKey: string;
      targetLanguage: string;
      tabId: number;
      videoTimeMs?: number;
      trackTitle?: string;
    }
  | { type: 'LYRICLENS_OFFSCREEN_STOP' }
  | {
      type: 'LYRICLENS_LIVE_CLOCK';
      videoTimeMs: number;
      paused: boolean;
      trackTitle?: string;
      targetLanguage?: string;
    }
  | {
      type: 'LYRICLENS_OFFSCREEN_CLOCK';
      videoTimeMs: number;
      paused: boolean;
      trackTitle?: string;
      targetLanguage?: string;
    }
  | { type: 'LYRICLENS_LIVE_STATUS'; status: LiveSessionStatus; error?: string; tabId?: number }
  | { type: 'LYRICLENS_LIVE_INTERIM'; text: string; tabId?: number }
  | {
      type: 'LYRICLENS_LIVE_FINAL';
      line: AnnotatedLine;
      detectedLanguage?: string;
      pronunciationSystem?: string;
      tabId?: number;
    }
  | { type: 'LYRICLENS_DEBUG_LOG'; entry: LiveDebugLogEntry; tabId?: number }
  | { type: 'LYRICLENS_TRIGGER_LRC_SEARCH'; title: string; artist?: string; targetLanguage: string }
  | { type: 'LYRICLENS_UPDATE_PREFS'; prefs: Partial<OverlayPreferences> }
  | { type: 'LYRICLENS_TOGGLE_OVERLAY'; visible?: boolean };
