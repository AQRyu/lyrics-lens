import {
  DEFAULT_OVERLAY_PREFS,
  type AnnotatedLine,
  type AnnotatedTrack,
  type OverlayPreferences,
  type TrackDisplayLayers,
} from './types.ts';
import { buildCacheKey } from './lrcParser.ts';

export const LYRICLENS_BACKUP_VERSION = 1;

export interface LyricLensBackupPayload {
  app: 'LyricLens';
  version: number;
  exportedAt: string;
  prefs: Partial<OverlayPreferences>;
  songDisplayLayers: Record<string, TrackDisplayLayers & { updatedAt?: number }>;
  tracks: AnnotatedTrack[];
}

export interface BackupImportSummary {
  tracksImported: number;
  songLayersImported: number;
  prefsImported: boolean;
}

export function createBackupPayload(params: {
  prefs: OverlayPreferences;
  songDisplayLayers: Record<string, TrackDisplayLayers & { updatedAt?: number }>;
  tracks: AnnotatedTrack[];
}): LyricLensBackupPayload {
  return {
    app: 'LyricLens',
    version: LYRICLENS_BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    prefs: { ...params.prefs },
    songDisplayLayers: { ...params.songDisplayLayers },
    tracks: params.tracks.map((t) => ({
      ...t,
      lines: Array.isArray(t.lines) ? t.lines.map((l) => ({ ...l })) : [],
    })),
  };
}

export function buildBackupFilename(): string {
  const isoDate = new Date().toISOString().slice(0, 10);
  return `lyriclens-backup-${isoDate}.json`;
}

const MAX_BACKUP_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_BACKUP_TRACKS = 400;
const MAX_BACKUP_LINES_PER_TRACK = 500;
const MAX_BACKUP_SONG_LAYERS = 500;
const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sanitizeLine(raw: unknown, idx: number): AnnotatedLine | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const original = typeof obj.original === 'string' ? obj.original.slice(0, 500) : '';
  const pronunciation = typeof obj.pronunciation === 'string' ? obj.pronunciation.slice(0, 500) : '';
  const translation = typeof obj.translation === 'string' ? obj.translation.slice(0, 600) : '';
  if (!original.trim() && !pronunciation.trim() && !translation.trim()) return null;
  const startTimeMs =
    typeof obj.startTimeMs === 'number' && Number.isFinite(obj.startTimeMs)
      ? Math.max(0, Math.round(obj.startTimeMs))
      : idx * 3000;
  const id =
    typeof obj.id === 'string' && obj.id.trim()
      ? obj.id.trim().slice(0, 120)
      : `line-${idx}-${startTimeMs}`;
  return {
    id,
    startTimeMs,
    original,
    pronunciation,
    translation,
    isFinal: typeof obj.isFinal === 'boolean' ? obj.isFinal : true,
  };
}

function sanitizeTrack(raw: unknown): AnnotatedTrack | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const videoId = typeof obj.videoId === 'string' ? obj.videoId.trim().slice(0, 200) : '';
  const targetLanguage =
    typeof obj.targetLanguage === 'string' && obj.targetLanguage.trim()
      ? obj.targetLanguage.trim().slice(0, 40)
      : 'English';
  if (!videoId || FORBIDDEN_OBJECT_KEYS.has(videoId)) return null;

  const rawLines = Array.isArray(obj.lines) ? obj.lines.slice(0, MAX_BACKUP_LINES_PER_TRACK) : [];
  const lines = rawLines
    .map((item, idx) => sanitizeLine(item, idx))
    .filter((item): item is AnnotatedLine => item !== null)
    .sort((a, b) => a.startTimeMs - b.startTimeMs);

  const isInstrumental = Boolean(obj.isInstrumental);
  if (lines.length === 0 && !isInstrumental) return null;

  // Always derive cacheKey from videoId + targetLanguage so crafted imports cannot overwrite
  // unrelated storage entries (such as API keys or overlay preferences).
  const cacheKey = buildCacheKey(videoId, targetLanguage);

  const displayLayersRaw =
    obj.displayLayers && typeof obj.displayLayers === 'object'
      ? (obj.displayLayers as Record<string, unknown>)
      : null;

  return {
    cacheKey,
    videoId,
    title:
      typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim().slice(0, 200) : videoId,
    artist: typeof obj.artist === 'string' ? obj.artist.trim().slice(0, 200) : '',
    source: obj.source === 'live' ? 'live' : 'lrc',
    provider:
      obj.provider === 'lrclib' ||
      obj.provider === 'kugou' ||
      obj.provider === 'netease' ||
      obj.provider === 'youtube-ai' ||
      obj.provider === 'custom'
        ? obj.provider
        : undefined,
    detectedLanguage:
      typeof obj.detectedLanguage === 'string' && obj.detectedLanguage.trim()
        ? obj.detectedLanguage.trim().slice(0, 60)
        : 'Auto-detect',
    pronunciationSystem:
      typeof obj.pronunciationSystem === 'string' && obj.pronunciationSystem.trim()
        ? obj.pronunciationSystem.trim().slice(0, 60)
        : 'None',
    targetLanguage,
    usedModel: typeof obj.usedModel === 'string' ? obj.usedModel.slice(0, 80) : undefined,
    offsetMs:
      typeof obj.offsetMs === 'number' && Number.isFinite(obj.offsetMs)
        ? Math.max(-600000, Math.min(600000, Math.round(obj.offsetMs)))
        : 0,
    displayLayers: displayLayersRaw
      ? {
          showOriginal: Boolean(displayLayersRaw.showOriginal),
          showPronunciation: Boolean(displayLayersRaw.showPronunciation),
          showTranslation: Boolean(displayLayersRaw.showTranslation),
        }
      : undefined,
    lrclibId:
      typeof obj.lrclibId === 'number' && Number.isFinite(obj.lrclibId)
        ? obj.lrclibId
        : undefined,
    durationSec:
      typeof obj.durationSec === 'number' && Number.isFinite(obj.durationSec)
        ? obj.durationSec
        : undefined,
    isTimingEstimated: typeof obj.isTimingEstimated === 'boolean' ? obj.isTimingEstimated : false,
    isInstrumental,
    lines,
    cachedAt:
      typeof obj.cachedAt === 'number' && Number.isFinite(obj.cachedAt)
        ? obj.cachedAt
        : Date.now(),
  };
}

function sanitizePrefs(raw: unknown): Partial<OverlayPreferences> | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const out: Partial<OverlayPreferences> = {};

  if (typeof obj.showOriginal === 'boolean') out.showOriginal = obj.showOriginal;
  if (typeof obj.showPronunciation === 'boolean') out.showPronunciation = obj.showPronunciation;
  if (typeof obj.showTranslation === 'boolean') out.showTranslation = obj.showTranslation;
  if (typeof obj.targetLanguage === 'string' && obj.targetLanguage.trim()) {
    out.targetLanguage = obj.targetLanguage.trim().slice(0, 40);
  }
  if (typeof obj.modelPreference === 'string' && obj.modelPreference.trim()) {
    out.modelPreference = obj.modelPreference.trim().slice(0, 80);
  }
  if (typeof obj.autoFetchNewSongs === 'boolean') out.autoFetchNewSongs = obj.autoFetchNewSongs;
  if (typeof obj.lrclibOnly === 'boolean') out.lrclibOnly = obj.lrclibOnly;
  if (obj.viewMode === 'card' || obj.viewMode === 'subtitle') out.viewMode = obj.viewMode;
  if (obj.pronunciationStyle === 'standard' || obj.pronunciationStyle === 'karaoke') {
    out.pronunciationStyle = obj.pronunciationStyle;
  }
  if (
    obj.transitionStyle === 'glide' ||
    obj.transitionStyle === 'focus' ||
    obj.transitionStyle === 'classic'
  ) {
    out.transitionStyle = obj.transitionStyle;
  }
  if (typeof obj.calmHighlight === 'boolean') {
    out.calmHighlight = obj.calmHighlight;
  }
  if (typeof obj.fontScale === 'number' && Number.isFinite(obj.fontScale)) {
    out.fontScale = Math.max(0.85, Math.min(1.4, obj.fontScale));
  }
  if (typeof obj.opacity === 'number' && Number.isFinite(obj.opacity)) {
    out.opacity = Math.max(0.25, Math.min(0.96, obj.opacity));
  }
  if (typeof obj.autoHideControls === 'boolean') out.autoHideControls = obj.autoHideControls;
  if (typeof obj.showLogs === 'boolean') out.showLogs = obj.showLogs;
  if (typeof obj.offsetMs === 'number' && Number.isFinite(obj.offsetMs)) {
    out.offsetMs = Math.max(-600000, Math.min(600000, Math.round(obj.offsetMs)));
  }
  if (typeof obj.collapsed === 'boolean') out.collapsed = obj.collapsed;
  if (obj.position && typeof obj.position === 'object') {
    const pos = obj.position as Record<string, unknown>;
    if (typeof pos.x === 'number' && typeof pos.y === 'number') {
      out.position = {
        x: Math.max(0, Math.round(pos.x)),
        y: Math.max(0, Math.round(pos.y)),
      };
    }
  }
  if (obj.size && typeof obj.size === 'object') {
    const sz = obj.size as Record<string, unknown>;
    if (
      typeof sz.width === 'number' &&
      Number.isFinite(sz.width) &&
      typeof sz.bodyHeight === 'number' &&
      Number.isFinite(sz.bodyHeight)
    ) {
      const nextSize: NonNullable<OverlayPreferences['size']> = {
        width: Math.max(340, Math.min(1100, Math.round(sz.width))),
        bodyHeight: Math.max(140, Math.min(720, Math.round(sz.bodyHeight))),
      };
      if (typeof sz.barWidth === 'number' && Number.isFinite(sz.barWidth)) {
        nextSize.barWidth = Math.max(380, Math.min(1200, Math.round(sz.barWidth)));
      }
      out.size = nextSize;
    }
  }

  return Object.keys(out).length > 0 ? out : null;
}

export function parseBackupPayload(jsonText: string): {
  prefs: Partial<OverlayPreferences> | null;
  songDisplayLayers: Record<string, TrackDisplayLayers & { updatedAt: number }>;
  tracks: AnnotatedTrack[];
} {
  if (typeof jsonText !== 'string' || jsonText.length > MAX_BACKUP_BYTES) {
    throw new Error('Backup file is too large (maximum 10 MB).');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('Invalid JSON file. Choose a LyricLens backup (.json) file.');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Backup file must be a JSON object.');
  }

  const root = parsed as Record<string, unknown>;
  const rawTracks = Array.isArray(root.tracks) ? root.tracks.slice(0, MAX_BACKUP_TRACKS) : [];
  const tracks = rawTracks
    .map((item) => sanitizeTrack(item))
    .filter((item): item is AnnotatedTrack => item !== null);

  const prefs = sanitizePrefs(root.prefs);

  const songDisplayLayers: Record<string, TrackDisplayLayers & { updatedAt: number }> = Object.create(
    null
  );
  if (root.songDisplayLayers && typeof root.songDisplayLayers === 'object' && !Array.isArray(root.songDisplayLayers)) {
    let layerCount = 0;
    for (const [vid, val] of Object.entries(root.songDisplayLayers as Record<string, unknown>)) {
      if (layerCount >= MAX_BACKUP_SONG_LAYERS) break;
      const cleanVid = vid.trim().slice(0, 200);
      if (!cleanVid || FORBIDDEN_OBJECT_KEYS.has(cleanVid) || !val || typeof val !== 'object') {
        continue;
      }
      const entry = val as Record<string, unknown>;
      songDisplayLayers[cleanVid] = {
        showOriginal: Boolean(entry.showOriginal),
        showPronunciation: Boolean(entry.showPronunciation),
        showTranslation: Boolean(entry.showTranslation),
        updatedAt:
          typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt)
            ? entry.updatedAt
            : Date.now(),
      };
      layerCount++;
    }
  }

  if (tracks.length === 0 && !prefs && Object.keys(songDisplayLayers).length === 0) {
    throw new Error('No LyricLens songs or settings found in this backup file.');
  }

  return { prefs, songDisplayLayers, tracks };
}

export function mergeOverlayPreferences(
  current: OverlayPreferences,
  imported: Partial<OverlayPreferences> | null
): OverlayPreferences {
  if (!imported) return current;
  return {
    ...DEFAULT_OVERLAY_PREFS,
    ...current,
    ...imported,
    position: imported.position ? { ...imported.position } : current.position,
  };
}
