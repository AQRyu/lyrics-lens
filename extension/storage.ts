import {
  DEFAULT_OVERLAY_PREFS,
  type AnnotatedTrack,
  type OverlayPreferences,
} from '../src/shared/types.ts';
import { buildCacheKey } from '../src/shared/lrcParser.ts';

const API_KEY_STORAGE_KEY = 'lyriclens_gemini_api_key';
const PREFS_STORAGE_KEY = 'lyriclens_overlay_prefs';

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
