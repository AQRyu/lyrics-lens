import { a as TARGET_LANGUAGES, i as setExtensionApiKey, n as getExtensionOverlayPrefs, r as saveExtensionOverlayPrefs, t as getExtensionApiKey } from "./chunks/storage-CVG8rH70.js";
// extension/popup.ts
var apiKeyInput = document.getElementById("apiKeyInput");
var saveKeyBtn = document.getElementById("saveKeyBtn");
var targetLangSelect = document.getElementById("targetLangSelect");
var autoFetchToggle = document.getElementById("autoFetchToggle");
var songQueryInput = document.getElementById("songQueryInput");
var fetchLrcBtn = document.getElementById("fetchLrcBtn");
var startLiveBtn = document.getElementById("startLiveBtn");
var stopLiveBtn = document.getElementById("stopLiveBtn");
var toggleOverlayBtn = document.getElementById("toggleOverlayBtn");
var statusMsg = document.getElementById("statusMsg");
function setStatus(text, variant = "neutral") {
	statusMsg.textContent = text;
	statusMsg.className = `status ${variant === "neutral" ? "" : variant}`;
}
async function initPopup() {
	for (const lang of TARGET_LANGUAGES) {
		const opt = document.createElement("option");
		opt.value = lang;
		opt.textContent = lang;
		targetLangSelect.appendChild(opt);
	}
	const [savedKey, prefs] = await Promise.all([getExtensionApiKey(), getExtensionOverlayPrefs()]);
	if (savedKey) apiKeyInput.value = savedKey;
	targetLangSelect.value = prefs.targetLanguage;
	autoFetchToggle.checked = Boolean(prefs.autoFetchNewSongs);
}
saveKeyBtn.addEventListener("click", async () => {
	const key = apiKeyInput.value.trim();
	if (!key) {
		setStatus("Enter a valid Gemini API key.", "err");
		return;
	}
	await setExtensionApiKey(key);
	setStatus("API key saved locally in chrome.storage.local.", "ok");
});
targetLangSelect.addEventListener("change", async () => {
	await saveExtensionOverlayPrefs({ targetLanguage: targetLangSelect.value });
	setStatus(`Target language set to ${targetLangSelect.value}.`, "ok");
});
autoFetchToggle.addEventListener("change", async () => {
	await saveExtensionOverlayPrefs({ autoFetchNewSongs: autoFetchToggle.checked });
	setStatus(autoFetchToggle.checked ? "Auto-fetch enabled for new playlist songs." : "Saved songs reload automatically; new songs wait for click.", "ok");
});
fetchLrcBtn.addEventListener("click", async () => {
	setStatus("Loading saved lyrics or annotating & saving for this song...");
	const res = await chrome.runtime.sendMessage({
		type: "LYRICLENS_TRIGGER_LRC_SEARCH",
		title: songQueryInput.value.trim(),
		targetLanguage: targetLangSelect.value
	});
	if (res?.ok) setStatus("Synced lyrics overlay updated on active tab.", "ok");
	else setStatus(res?.error || "Could not reach active tab.", "err");
});
startLiveBtn.addEventListener("click", async () => {
	setStatus("Starting tabCapture + gemini-3.5-transcribe-live...");
	const res = await chrome.runtime.sendMessage({
		type: "LYRICLENS_START_LIVE",
		targetLanguage: targetLangSelect.value
	});
	if (res?.ok) setStatus("Live listening active. Speaker audio remains connected.", "ok");
	else setStatus(res?.error || "Failed to start live capture.", "err");
});
stopLiveBtn.addEventListener("click", async () => {
	await chrome.runtime.sendMessage({ type: "LYRICLENS_STOP_LIVE" });
	setStatus("Stopped live tab audio capture.", "neutral");
});
toggleOverlayBtn.addEventListener("click", async () => {
	const res = await chrome.runtime.sendMessage({ type: "LYRICLENS_INJECT_AND_TOGGLE" });
	if (res?.ok) setStatus("Toggled floating lyrics overlay.", "ok");
	else setStatus(res?.error || "Open a YouTube or music video tab first.", "err");
});
initPopup();
