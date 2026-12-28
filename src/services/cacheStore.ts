import {
  DEFAULT_OVERLAY_PREFS,
  type AnnotatedTrack,
  type OverlayPreferences,
  type TrackDisplayLayers,
} from '../shared/types.ts';
import { buildCacheKey } from '../shared/lrcParser.ts';
import {
  createBackupPayload,
  mergeOverlayPreferences,
  parseBackupPayload,
  type BackupImportSummary,
  type LyricLensBackupPayload,
} from '../shared/backupStore.ts';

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

const MAX_CACHED_TRACKS = 200;

export function saveCachedTrack(track: AnnotatedTrack): boolean {
  const idx = readIndex();
  const deduped = Array.from(new Set([track.cacheKey, ...idx]));
  const kept = deduped.slice(0, MAX_CACHED_TRACKS);
  const evicted = deduped.slice(MAX_CACHED_TRACKS);
  for (const oldKey of evicted) {
    try {
      localStorage.removeItem(oldKey);
    } catch {
      // Ignore cleanup errors
    }
  }

  const serialized = JSON.stringify(track);
  try {
    localStorage.setItem(track.cacheKey, serialized);
    writeIndex(kept);
    return true;
  } catch {
    // Storage quota reached — evict up to 10 oldest tracks and retry once
    let trimmed = [...kept];
    for (let attempt = 0; attempt < 2 && trimmed.length > 1; attempt++) {
      const dropCount = Math.min(5, trimmed.length - 1);
      const toDrop = trimmed.splice(trimmed.length - dropCount, dropCount);
      for (const oldKey of toDrop) {
        try {
          localStorage.removeItem(oldKey);
        } catch {
          // Ignore
        }
      }
      try {
        localStorage.setItem(track.cacheKey, serialized);
        writeIndex(trimmed);
        return true;
      } catch {
        // Continue evicting
      }
    }
    return false;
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

export function exportLocalBackup(): LyricLensBackupPayload {
  return createBackupPayload({
    prefs: loadOverlayPreferences(),
    songDisplayLayers: readSongLayersMap(),
    tracks: listCachedTracks(),
  });
}

export function importLocalBackup(jsonText: string): BackupImportSummary {
  const parsed = parseBackupPayload(jsonText);

  for (const track of parsed.tracks) {
    saveCachedTrack(track);
  }

  const importedLayerKeys = Object.keys(parsed.songDisplayLayers);
  if (importedLayerKeys.length > 0) {
    try {
      const merged: StoredSongLayersMap = {
        ...readSongLayersMap(),
        ...parsed.songDisplayLayers,
      };
      const entries = Object.entries(merged).sort(
        (a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0)
      );
      localStorage.setItem(SONG_DISPLAY_LAYERS_KEY, JSON.stringify(Object.fromEntries(entries.slice(0, 400))));
    } catch {
      // Ignore storage quota errors
    }
  }

  if (parsed.prefs) {
    const mergedPrefs = mergeOverlayPreferences(loadOverlayPreferences(), parsed.prefs);
    saveOverlayPreferences(mergedPrefs);
  }

  return {
    tracksImported: parsed.tracks.length,
    songLayersImported: importedLayerKeys.length,
    prefsImported: Boolean(parsed.prefs),
  };
}
