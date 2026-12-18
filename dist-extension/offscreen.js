import { a as LIVE_TRANSCRIPTION_MODEL, i as LIVE_SESSION_ROLLOVER_MS, n as annotateSingleLineInExtension, o as GoogleGenAI, s as Modality } from "./chunks/geminiExtensionClient-B5_Pvc8t.js";
// extension/offscreen.ts
var mediaStream = null;
var audioContext = null;
var sourceNode = null;
var workletNode = null;
var liveSession = null;
var rolloverTimer = null;
var isActive = false;
var currentApiKey = "";
var currentTargetLanguage = "English";
var currentTabId;
var startedAtMs = 0;
var recentFinalLines = [];
function int16BufferToBase64(buffer) {
	const bytes = new Uint8Array(buffer);
	let binary = "";
	const chunkSize = 32768;
	for (let i = 0; i < bytes.length; i += chunkSize) binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
	return btoa(binary);
}
function relayToTab(payload) {
	chrome.runtime.sendMessage({
		...payload,
		tabId: currentTabId
	}).catch(() => {});
}
async function connectGeminiLiveSession() {
	if (!isActive || !currentApiKey) return;
	liveSession = await new GoogleGenAI({
		apiKey: currentApiKey,
		apiVersion: "v1beta"
	}).live.connect({
		model: LIVE_TRANSCRIPTION_MODEL,
		config: {
			responseModalities: [Modality.TEXT],
			inputAudioTranscription: { languageCodes: [] }
		},
		callbacks: {
			onopen: () => {
				relayToTab({
					type: "LYRICLENS_LIVE_STATUS",
					status: "listening"
				});
			},
			onmessage: (message) => {
				const content = message.serverContent;
				if (content?.interimInputTranscription?.text) relayToTab({
					type: "LYRICLENS_LIVE_INTERIM",
					text: content.interimInputTranscription.text
				});
				if (content?.inputTranscription?.text) {
					const text = content.inputTranscription.text.trim();
					if (text) {
						relayToTab({
							type: "LYRICLENS_LIVE_INTERIM",
							text: ""
						});
						handleFinalizedLine(text);
					}
				}
			},
			onerror: (err) => {
				if (!isActive) return;
				relayToTab({
					type: "LYRICLENS_LIVE_STATUS",
					status: "error",
					error: err instanceof Error ? err.message : "Gemini Live transcription error"
				});
			},
			onclose: () => {
				if (isActive) rolloverLiveSession();
			}
		}
	});
	if (rolloverTimer) window.clearTimeout(rolloverTimer);
	rolloverTimer = window.setTimeout(() => {
		if (isActive) rolloverLiveSession();
	}, LIVE_SESSION_ROLLOVER_MS);
}
async function rolloverLiveSession() {
	if (!isActive) return;
	relayToTab({
		type: "LYRICLENS_LIVE_STATUS",
		status: "reconnecting"
	});
	try {
		liveSession?.close();
	} catch {}
	liveSession = null;
	await new Promise((r) => setTimeout(r, 350));
	if (isActive) try {
		await connectGeminiLiveSession();
	} catch (err) {
		relayToTab({
			type: "LYRICLENS_LIVE_STATUS",
			status: "error",
			error: err instanceof Error ? err.message : "Failed to reconnect Live session"
		});
	}
}
async function handleFinalizedLine(originalText) {
	const previousTwo = recentFinalLines.slice(-2);
	recentFinalLines.push(originalText);
	const baseLine = {
		id: `ext-live-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
		startTimeMs: Math.max(0, Date.now() - startedAtMs),
		original: originalText,
		pronunciation: "",
		translation: "",
		isFinal: true
	};
	relayToTab({
		type: "LYRICLENS_LIVE_FINAL",
		line: baseLine
	});
	try {
		const annotated = await annotateSingleLineInExtension({
			apiKey: currentApiKey,
			line: originalText,
			previousLines: previousTwo,
			targetLanguage: currentTargetLanguage
		});
		relayToTab({
			type: "LYRICLENS_LIVE_FINAL",
			line: {
				...baseLine,
				pronunciation: annotated.pronunciation,
				translation: annotated.translation
			},
			detectedLanguage: annotated.detectedLanguage,
			pronunciationSystem: annotated.pronunciationSystem
		});
	} catch {}
}
async function startTabCapture(params) {
	stopTabCapture();
	isActive = true;
	currentApiKey = params.apiKey;
	currentTargetLanguage = params.targetLanguage || "English";
	currentTabId = params.tabId;
	startedAtMs = Date.now();
	recentFinalLines = [];
	relayToTab({
		type: "LYRICLENS_LIVE_STATUS",
		status: "connecting"
	});
	const constraints = {
		audio: { mandatory: {
			chromeMediaSource: "tab",
			chromeMediaSourceId: params.streamId
		} },
		video: false
	};
	mediaStream = await navigator.mediaDevices.getUserMedia(constraints);
	audioContext = new AudioContext();
	sourceNode = audioContext.createMediaStreamSource(mediaStream);
	sourceNode.connect(audioContext.destination);
	const workletUrl = chrome.runtime.getURL("pcm-worklet.js");
	await audioContext.audioWorklet.addModule(workletUrl);
	workletNode = new AudioWorkletNode(audioContext, "lyriclens-pcm-processor");
	workletNode.port.onmessage = (event) => {
		if (!isActive || !liveSession) return;
		const base64Pcm = int16BufferToBase64(event.data);
		try {
			liveSession.sendRealtimeInput({ audio: {
				data: base64Pcm,
				mimeType: "audio/pcm;rate=16000"
			} });
		} catch {}
	};
	sourceNode.connect(workletNode);
	await connectGeminiLiveSession();
}
function stopTabCapture() {
	isActive = false;
	if (rolloverTimer) {
		window.clearTimeout(rolloverTimer);
		rolloverTimer = null;
	}
	try {
		liveSession?.close();
	} catch {}
	liveSession = null;
	try {
		workletNode?.disconnect();
		sourceNode?.disconnect();
	} catch {}
	workletNode = null;
	sourceNode = null;
	if (mediaStream) {
		for (const track of mediaStream.getTracks()) track.stop();
		mediaStream = null;
	}
	if (audioContext) {
		audioContext.close().catch(() => {});
		audioContext = null;
	}
	relayToTab({
		type: "LYRICLENS_LIVE_STATUS",
		status: "idle"
	});
}
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
	if (message?.type === "LYRICLENS_OFFSCREEN_START") {
		startTabCapture(message).then(() => sendResponse({ ok: true })).catch((err) => {
			const msg = err instanceof Error ? err.message : String(err);
			relayToTab({
				type: "LYRICLENS_LIVE_STATUS",
				status: "error",
				error: msg
			});
			stopTabCapture();
			sendResponse({
				ok: false,
				error: msg
			});
		});
		return true;
	}
	if (message?.type === "LYRICLENS_OFFSCREEN_STOP") {
		stopTabCapture();
		sendResponse({ ok: true });
		return false;
	}
	return false;
});
