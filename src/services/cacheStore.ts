import {
  DEFAULT_OVERLAY_PREFS,
  type AnnotatedTrack,
  type OverlayPreferences,
  type TrackDisplayLayers,
} from '../shared/types.ts';
import { buildCacheKey } from '../shared/lrcParser.ts';

const TRACK_CACHE_INDEX_KEY = 'lyriclens:track_cache_index';
const OVERLAY_PREFS_KEY = 'lyriclens:overlay_prefs';
const SONG_DISPLAY_LAYERS_KEY = 'lyriclens:song_display_layers';

function readIndex(): string[] {
  try {
    const raw = localStorage.getItem(TRACK_CACHE_INDEX_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeIndex(keys: string[]): void {
  try {
    localStorage.setItem(TRACK_CACHE_INDEX_KEY, JSON.stringify(Array.from(new Set(keys))));
  } catch {
    // Ignore storage quota errors
  }
}

export function getCachedTrack(videoId: string, targetLanguage: string): AnnotatedTrack | null {
  try {
    const key = buildCacheKey(videoId, targetLanguage);
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as AnnotatedTrack;
  } catch {
    return null;
  }
}

export function saveCachedTrack(track: AnnotatedTrack): void {
  try {
    localStorage.setItem(track.cacheKey, JSON.stringify(track));
    const idx = readIndex();
    idx.unshift(track.cacheKey);
    // Keep up to 200 saved songs in localStorage
    const trimmed = Array.from(new Set(idx)).slice(0, 200);
    writeIndex(trimmed);
  } catch {
    // Ignore storage quota errors
  }
}

export function updateCachedTrackOffset(
  videoId: string,
  targetLanguage: string,
  offsetMs: number
): void {
  if (!videoId) return;
  const existing = getCachedTrack(videoId, targetLanguage);
  if (!existing) return;
  saveCachedTrack({ ...existing, offsetMs });
}

interface StoredSongLayersMap {
  [videoId: string]: TrackDisplayLayers & { updatedAt: number };
}

function readSongLayersMap(): StoredSongLayersMap {
  try {
    const raw = localStorage.getItem(SONG_DISPLAY_LAYERS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as StoredSongLayersMap) : {};
  } catch {
    return {};
  }
}

export function getSongDisplayLayers(videoId: string): TrackDisplayLayers | null {
  if (!videoId) return null;
  const entry = readSongLayersMap()[videoId];
  if (!entry) return null;
  return {
    showOriginal: Boolean(entry.showOriginal),
    showPronunciation: Boolean(entry.showPronunciation),
    showTranslation: Boolean(entry.showTranslation),
  };
}

export function saveSongDisplayLayers(
  videoId: string,
  layers: TrackDisplayLayers,
  targetLanguage?: string
): void {
  if (!videoId) return;
  try {
    const map = readSongLayersMap();
    map[videoId] = {
      showOriginal: Boolean(layers.showOriginal),
      showPronunciation: Boolean(layers.showPronunciation),
      showTranslation: Boolean(layers.showTranslation),
      updatedAt: Date.now(),
    };
    const entries = Object.entries(map).sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0));
    const trimmed = Object.fromEntries(entries.slice(0, 300));
    localStorage.setItem(SONG_DISPLAY_LAYERS_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota errors
  }

  if (targetLanguage) {
    const existing = getCachedTrack(videoId, targetLanguage);
    if (existing) {
      saveCachedTrack({ ...existing, displayLayers: { ...layers } });
    }
  }
}

export function listCachedTracks(): AnnotatedTrack[] {
  const keys = readIndex();
  const tracks: AnnotatedTrack[] = [];
  for (const key of keys) {
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        tracks.push(JSON.parse(raw) as AnnotatedTrack);
      }
    } catch {
      // Skip malformed entry
    }
  }
  return tracks.sort((a, b) => b.cachedAt - a.cachedAt);
}

export function deleteCachedTrack(cacheKey: string): void {
  try {
    localStorage.removeItem(cacheKey);
    const next = readIndex().filter((k) => k !== cacheKey);
    writeIndex(next);
  } catch {
    // Ignore errors
  }
}

export function clearAllCachedTracks(): void {
  const keys = readIndex();
  for (const key of keys) {
    try {
      localStorage.removeItem(key);
    } catch {
      // Ignore
    }
  }
  writeIndex([]);
}

export function loadOverlayPreferences(): OverlayPreferences {
  try {
    const raw = localStorage.getItem(OVERLAY_PREFS_KEY);
    if (!raw) return { ...DEFAULT_OVERLAY_PREFS };
    const parsed = JSON.parse(raw) as Partial<OverlayPreferences>;
    return {
      ...DEFAULT_OVERLAY_PREFS,
      ...parsed,
      position: {
        ...DEFAULT_OVERLAY_PREFS.position,
        ...(parsed.position ?? {}),
      },
    };
  } catch {
    return { ...DEFAULT_OVERLAY_PREFS };
  }
}

export function saveOverlayPreferences(prefs: OverlayPreferences): void {
  try {
    localStorage.setItem(OVERLAY_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore errors
  }
}
