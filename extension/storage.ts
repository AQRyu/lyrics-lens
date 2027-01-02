import {
  DEFAULT_OVERLAY_PREFS,
  type AnnotatedTrack,
  type OverlayPreferences,
  type TrackDisplayLayers,
} from '../src/shared/types.ts';
import { buildCacheKey } from '../src/shared/lrcParser.ts';
import {
  createBackupPayload,
  mergeOverlayPreferences,
  parseBackupPayload,
  type BackupImportSummary,
  type LyricLensBackupPayload,
} from '../src/shared/backupStore.ts';

const API_KEY_STORAGE_KEY = 'lyriclens_gemini_api_key';
const PREFS_STORAGE_KEY = 'lyriclens_overlay_prefs';
const SONG_LAYERS_STORAGE_KEY = 'lyriclens_song_display_layers';

export async function getExtensionApiKey(): Promise<string> {
  const result = await chrome.storage.local.get(API_KEY_STORAGE_KEY);
  return typeof result[API_KEY_STORAGE_KEY] === 'string'
    ? result[API_KEY_STORAGE_KEY].trim()
    : '';
}

export async function setExtensionApiKey(apiKey: string): Promise<void> {
  await chrome.storage.local.set({ [API_KEY_STORAGE_KEY]: apiKey.trim() });
}

export async function clearExtensionApiKey(): Promise<void> {
  await chrome.storage.local.remove(API_KEY_STORAGE_KEY);
}

export async function getExtensionOverlayPrefs(): Promise<OverlayPreferences> {
  const result = await chrome.storage.local.get(PREFS_STORAGE_KEY);
  const stored = result[PREFS_STORAGE_KEY] as Partial<OverlayPreferences> | undefined;
  return {
    ...DEFAULT_OVERLAY_PREFS,
    ...(stored ?? {}),
    position: {
      ...DEFAULT_OVERLAY_PREFS.position,
      ...(stored?.position ?? {}),
    },
  };
}

export async function saveExtensionOverlayPrefs(
  partial: Partial<OverlayPreferences>
): Promise<OverlayPreferences> {
  const current = await getExtensionOverlayPrefs();
  const next: OverlayPreferences = {
    ...current,
    ...partial,
    position: partial.position ? { ...partial.position } : current.position,
  };
  await chrome.storage.local.set({ [PREFS_STORAGE_KEY]: next });
  return next;
}

const CACHE_INDEX_STORAGE_KEY = 'lyriclens_track_cache_index';
export const MAX_EXTENSION_CACHED_TRACKS = 200;

export async function getCachedExtensionTrack(
  videoId: string,
  targetLanguage: string
): Promise<AnnotatedTrack | null> {
  const key = buildCacheKey(videoId, targetLanguage);
  const result = await chrome.storage.local.get(key);
  return (result[key] as AnnotatedTrack | undefined) ?? null;
}

export async function saveCachedExtensionTrack(track: AnnotatedTrack): Promise<void> {
  const idxRes = await chrome.storage.local.get(CACHE_INDEX_STORAGE_KEY);
  const existingIdx = Array.isArray(idxRes[CACHE_INDEX_STORAGE_KEY])
    ? (idxRes[CACHE_INDEX_STORAGE_KEY] as string[])
    : [];
  const deduped = Array.from(new Set([track.cacheKey, ...existingIdx]));
  const nextIdx = deduped.slice(0, MAX_EXTENSION_CACHED_TRACKS);
  const evicted = deduped.slice(MAX_EXTENSION_CACHED_TRACKS);

  await chrome.storage.local.set({
    [track.cacheKey]: track,
    [CACHE_INDEX_STORAGE_KEY]: nextIdx,
  });

  if (evicted.length > 0) {
    await chrome.storage.local.remove(evicted).catch(() => {});
  }
}

export async function getExtensionStorageStats(): Promise<{
  savedTracks: number;
  maxTracks: number;
  bytesInUse: number;
}> {
  const idxRes = await chrome.storage.local.get(CACHE_INDEX_STORAGE_KEY);
  const keys = Array.isArray(idxRes[CACHE_INDEX_STORAGE_KEY])
    ? (idxRes[CACHE_INDEX_STORAGE_KEY] as string[])
    : [];
  let bytesInUse = 0;
  try {
    if (typeof chrome.storage.local.getBytesInUse === 'function') {
      bytesInUse = await chrome.storage.local.getBytesInUse(null);
    }
  } catch {
    // Fallback if getBytesInUse is unavailable
  }
  return {
    savedTracks: keys.length,
    maxTracks: MAX_EXTENSION_CACHED_TRACKS,
    bytesInUse,
  };
}

export async function clearAllExtensionLyricsData(): Promise<{ removedTracks: number }> {
  const idxRes = await chrome.storage.local.get(CACHE_INDEX_STORAGE_KEY);
  const keys = Array.isArray(idxRes[CACHE_INDEX_STORAGE_KEY])
    ? (idxRes[CACHE_INDEX_STORAGE_KEY] as string[])
    : [];
  const toRemove = [...keys, CACHE_INDEX_STORAGE_KEY, SONG_LAYERS_STORAGE_KEY];
  await chrome.storage.local.remove(toRemove);
  return { removedTracks: keys.length };
}

export async function updateCachedExtensionTrackOffset(
  videoId: string,
  targetLanguage: string,
  offsetMs: number
): Promise<void> {
  if (!videoId) return;
  const existing = await getCachedExtensionTrack(videoId, targetLanguage);
  if (!existing) return;
  await saveCachedExtensionTrack({ ...existing, offsetMs });
}

interface StoredExtSongLayersMap {
  [videoId: string]: TrackDisplayLayers & { updatedAt: number };
}

export async function getExtensionSongDisplayLayers(
  videoId: string
): Promise<TrackDisplayLayers | null> {
  if (!videoId) return null;
  const res = await chrome.storage.local.get(SONG_LAYERS_STORAGE_KEY);
  const map = (res[SONG_LAYERS_STORAGE_KEY] as StoredExtSongLayersMap | undefined) ?? {};
  const entry = map[videoId];
  if (!entry) return null;
  return {
    showOriginal: Boolean(entry.showOriginal),
    showPronunciation: Boolean(entry.showPronunciation),
    showTranslation: Boolean(entry.showTranslation),
  };
}

export async function saveExtensionSongDisplayLayers(
  videoId: string,
  layers: TrackDisplayLayers,
  targetLanguage?: string
): Promise<void> {
  if (!videoId) return;
  const res = await chrome.storage.local.get(SONG_LAYERS_STORAGE_KEY);
  const map: StoredExtSongLayersMap = {
    ...((res[SONG_LAYERS_STORAGE_KEY] as StoredExtSongLayersMap | undefined) ?? {}),
    [videoId]: {
      showOriginal: Boolean(layers.showOriginal),
      showPronunciation: Boolean(layers.showPronunciation),
      showTranslation: Boolean(layers.showTranslation),
      updatedAt: Date.now(),
    },
  };
  const entries = Object.entries(map).sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0));
  const trimmed = Object.fromEntries(entries.slice(0, 300));
  await chrome.storage.local.set({ [SONG_LAYERS_STORAGE_KEY]: trimmed });

  if (targetLanguage) {
    const existing = await getCachedExtensionTrack(videoId, targetLanguage);
    if (existing) {
      await saveCachedExtensionTrack({ ...existing, displayLayers: { ...layers } });
    }
  }
}

export async function exportExtensionBackup(): Promise<LyricLensBackupPayload> {
  const [prefs, idxRes, layersRes] = await Promise.all([
    getExtensionOverlayPrefs(),
    chrome.storage.local.get(CACHE_INDEX_STORAGE_KEY),
    chrome.storage.local.get(SONG_LAYERS_STORAGE_KEY),
  ]);
  const keys = Array.isArray(idxRes[CACHE_INDEX_STORAGE_KEY])
    ? (idxRes[CACHE_INDEX_STORAGE_KEY] as string[])
    : [];
  const tracksMap = keys.length > 0 ? await chrome.storage.local.get(keys) : {};
  const tracks: AnnotatedTrack[] = [];
  for (const key of keys) {
    const item = tracksMap[key] as AnnotatedTrack | undefined;
    if (item && typeof item === 'object' && item.videoId) {
      tracks.push(item);
    }
  }
  const songDisplayLayers =
    (layersRes[SONG_LAYERS_STORAGE_KEY] as StoredExtSongLayersMap | undefined) ?? {};
  return createBackupPayload({
    prefs,
    songDisplayLayers,
    tracks: tracks.sort((a, b) => (b.cachedAt || 0) - (a.cachedAt || 0)),
  });
}

export async function importExtensionBackup(jsonText: string): Promise<BackupImportSummary> {
  const parsed = parseBackupPayload(jsonText);
  const [currentPrefs, idxRes, layersRes] = await Promise.all([
    getExtensionOverlayPrefs(),
    chrome.storage.local.get(CACHE_INDEX_STORAGE_KEY),
    chrome.storage.local.get(SONG_LAYERS_STORAGE_KEY),
  ]);

  const toWrite: Record<string, unknown> = {};
  const existingKeys = Array.isArray(idxRes[CACHE_INDEX_STORAGE_KEY])
    ? (idxRes[CACHE_INDEX_STORAGE_KEY] as string[])
    : [];
  const nextKeys = [...existingKeys];

  for (const track of parsed.tracks) {
    toWrite[track.cacheKey] = track;
    nextKeys.unshift(track.cacheKey);
  }
  const evictedKeys: string[] = [];
  if (parsed.tracks.length > 0) {
    const deduped = Array.from(new Set(nextKeys));
    const kept = deduped.slice(0, MAX_EXTENSION_CACHED_TRACKS);
    evictedKeys.push(...deduped.slice(MAX_EXTENSION_CACHED_TRACKS));
    toWrite[CACHE_INDEX_STORAGE_KEY] = kept;
  }

  const existingLayers =
    (layersRes[SONG_LAYERS_STORAGE_KEY] as StoredExtSongLayersMap | undefined) ?? {};
  const importedLayerKeys = Object.keys(parsed.songDisplayLayers);
  if (importedLayerKeys.length > 0) {
    const mergedLayers: StoredExtSongLayersMap = {
      ...existingLayers,
      ...parsed.songDisplayLayers,
    };
    const trimmedLayers = Object.fromEntries(
      Object.entries(mergedLayers)
        .sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0))
        .slice(0, 400)
    );
    toWrite[SONG_LAYERS_STORAGE_KEY] = trimmedLayers;
  }

  if (parsed.prefs) {
    toWrite[PREFS_STORAGE_KEY] = mergeOverlayPreferences(currentPrefs, parsed.prefs);
  }

  if (Object.keys(toWrite).length > 0) {
    await chrome.storage.local.set(toWrite);
  }
  if (evictedKeys.length > 0) {
    await chrome.storage.local.remove(evictedKeys).catch(() => {});
  }

  return {
    tracksImported: parsed.tracks.length,
    songLayersImported: importedLayerKeys.length,
    prefsImported: Boolean(parsed.prefs),
  };
}

export const OPTIONAL_REGIONAL_ORIGINS: string[] = [
  'https://mobiles.kugou.com/*',
  'https://krcs.kugou.com/*',
  'https://lyrics.kugou.com/*',
  'https://music.163.com/*',
];

export async function hasOptionalRegionalPermissions(): Promise<boolean> {
  try {
    if (!chrome.permissions?.contains) return false;
    return await chrome.permissions.contains({ origins: OPTIONAL_REGIONAL_ORIGINS });
  } catch {
    return false;
  }
}


