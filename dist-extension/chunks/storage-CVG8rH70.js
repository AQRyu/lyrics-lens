// src/shared/types.ts
var TARGET_LANGUAGES = [
	"English",
	"Spanish",
	"French",
	"German",
	"Vietnamese",
	"Japanese",
	"Korean",
	"Chinese (Simplified)",
	"Portuguese"
];
var DEFAULT_OVERLAY_PREFS = {
	showOriginal: true,
	showPronunciation: true,
	showTranslation: true,
	targetLanguage: "English",
	modelPreference: "auto",
	autoFetchNewSongs: false,
	viewMode: "card",
	fontScale: 1,
	opacity: .92,
	showLogs: false,
	offsetMs: 0,
	collapsed: false,
	position: {
		x: 24,
		y: 24
	}
};
// extension/storage.ts
var API_KEY_STORAGE_KEY = "lyriclens_gemini_api_key";
var PREFS_STORAGE_KEY = "lyriclens_overlay_prefs";
async function getExtensionApiKey() {
	const result = await chrome.storage.local.get(API_KEY_STORAGE_KEY);
	return typeof result[API_KEY_STORAGE_KEY] === "string" ? result[API_KEY_STORAGE_KEY].trim() : "";
}
async function setExtensionApiKey(apiKey) {
	await chrome.storage.local.set({ [API_KEY_STORAGE_KEY]: apiKey.trim() });
}
async function getExtensionOverlayPrefs() {
	const stored = (await chrome.storage.local.get(PREFS_STORAGE_KEY))[PREFS_STORAGE_KEY];
	return {
		...DEFAULT_OVERLAY_PREFS,
		...stored ?? {},
		position: {
			...DEFAULT_OVERLAY_PREFS.position,
			...stored?.position ?? {}
		}
	};
}
async function saveExtensionOverlayPrefs(partial) {
	const current = await getExtensionOverlayPrefs();
	const next = {
		...current,
		...partial,
		position: partial.position ? { ...partial.position } : current.position
	};
	await chrome.storage.local.set({ [PREFS_STORAGE_KEY]: next });
	return next;
}
export { TARGET_LANGUAGES as a, setExtensionApiKey as i, getExtensionOverlayPrefs as n, saveExtensionOverlayPrefs as r, getExtensionApiKey as t };
