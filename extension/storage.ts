import {
  DEFAULT_OVERLAY_PREFS,
  type AnnotatedTrack,
  type OverlayPreferences,
  type TrackDisplayLayers,
} from '../src/shared/types.ts';
import { buildCacheKey } from '../src/shared/lrcParser.ts';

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
  const nextIdx = Array.from(new Set([track.cacheKey, ...existingIdx])).slice(0, 200);
  await chrome.storage.local.set({
    [track.cacheKey]: track,
    [CACHE_INDEX_STORAGE_KEY]: nextIdx,
  });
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
