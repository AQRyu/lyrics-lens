import { a as transcribeLiveAudioChunkInExtension } from "./chunks/geminiExtensionClient-BaDbsxne.js";
// src/shared/lrcParser.ts
/**
* Formats milliseconds into tabular MM:SS.cc display format.
*/
function formatTimestamp(ms, includeCentiseconds = false) {
	const safeMs = Math.max(0, Math.round(ms));
	const totalSeconds = Math.floor(safeMs / 1e3);
	const minutes = Math.floor(totalSeconds / 60);
	const seconds = totalSeconds % 60;
	const centiseconds = Math.floor(safeMs % 1e3 / 10);
	const mm = String(minutes).padStart(2, "0");
	const ss = String(seconds).padStart(2, "0");
	if (!includeCentiseconds) return `${mm}:${ss}`;
	return `${mm}:${ss}.${String(centiseconds).padStart(2, "0")}`;
}
// src/shared/liveAudioWindow.ts
/**
* Connects a Web Audio source node into a vocal-presence bandpass chain before feeding
* the PCM AudioWorkletNode. Does NOT affect the raw passthrough to audioCtx.destination.
*/
function connectWithVocalFilter(audioCtx, sourceNode, workletNode) {
	const highPass = audioCtx.createBiquadFilter();
	highPass.type = "highpass";
	highPass.frequency.value = 140;
	highPass.Q.value = .7;
	const vocalPresence = audioCtx.createBiquadFilter();
	vocalPresence.type = "peaking";
	vocalPresence.frequency.value = 1800;
	vocalPresence.Q.value = .9;
	vocalPresence.gain.value = 5;
	const lowPass = audioCtx.createBiquadFilter();
	lowPass.type = "lowpass";
	lowPass.frequency.value = 7200;
	lowPass.Q.value = .7;
	sourceNode.connect(highPass);
	highPass.connect(vocalPresence);
	vocalPresence.connect(lowPass);
	lowPass.connect(workletNode);
	return [
		highPass,
		vocalPresence,
		lowPass
	];
}
/**
* Encodes 16 kHz mono signed 16-bit PCM samples into a complete base64 WAV file (audio/wav).
* Works identically in browser windows, Web Workers, and Chrome MV3 offscreen documents.
*/
function encodeInt16ToWavBase64(samples, sampleRate = 16e3) {
	const dataByteLength = samples.length * 2;
	const buffer = new ArrayBuffer(44 + dataByteLength);
	const view = new DataView(buffer);
	const writeAscii = (offset, str) => {
		for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
	};
	writeAscii(0, "RIFF");
	view.setUint32(4, 36 + dataByteLength, true);
	writeAscii(8, "WAVE");
	writeAscii(12, "fmt ");
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true);
	view.setUint16(22, 1, true);
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, sampleRate * 2, true);
	view.setUint16(32, 2, true);
	view.setUint16(34, 16, true);
	writeAscii(36, "data");
	view.setUint32(40, dataByteLength, true);
	const outBytes = new Uint8Array(buffer);
	const pcmBytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
	outBytes.set(pcmBytes, 44);
	let binary = "";
	const chunkSize = 32768;
	for (let i = 0; i < outBytes.length; i += chunkSize) binary += String.fromCharCode(...outBytes.subarray(i, i + chunkSize));
	return btoa(binary);
}
function computeInt16Rms(samples) {
	if (samples.length === 0) return 0;
	let sumSq = 0;
	const stride = Math.max(1, Math.floor(samples.length / 2e3));
	let count = 0;
	for (let i = 0; i < samples.length; i += stride) {
		const norm = samples[i] / 32768;
		sumSq += norm * norm;
		count++;
	}
	return Math.sqrt(sumSq / Math.max(1, count));
}
/**
* Buffers continuous 16 kHz mono PCM chunks into overlapping 5.5s WAV windows emitted every 4.5s,
* anchored to the real video playback timestamp and automatically pausing/resetting on video pause or seek.
*/
var RollingPcmWindowBuffer = class {
	constructor(options) {
		this.chunks = [];
		this.totalSamples = 0;
		this.tailOverlap = /* @__PURE__ */ new Int16Array(0);
		this.currentWindowStartVideoMs = 0;
		this.lastKnownVideoMs = 0;
		this.lastClockSyncPerfMs = 0;
		this.paused = false;
		this.sampleRate = options?.sampleRate ?? 16e3;
		this.stepSamples = Math.round((options?.stepSec ?? 4.5) * this.sampleRate);
		this.overlapSamples = Math.round((options?.overlapSec ?? 1) * this.sampleRate);
		this.minRmsThreshold = options?.minRmsThreshold ?? .004;
		this.lastKnownVideoMs = Math.max(0, options?.initialVideoMs ?? 0);
		this.currentWindowStartVideoMs = this.lastKnownVideoMs;
		this.lastClockSyncPerfMs = performance.now();
	}
	getEstimatedVideoMs() {
		if (this.paused) return this.lastKnownVideoMs;
		const elapsed = Math.max(0, performance.now() - this.lastClockSyncPerfMs);
		return Math.max(0, this.lastKnownVideoMs + elapsed);
	}
	syncClock(videoTimeMs, paused) {
		const safeMs = Math.max(0, videoTimeMs);
		const estimated = this.getEstimatedVideoMs();
		const jumped = Math.abs(safeMs - estimated) > 2500;
		this.lastKnownVideoMs = safeMs;
		this.lastClockSyncPerfMs = performance.now();
		this.paused = paused;
		if (jumped) {
			this.chunks = [];
			this.totalSamples = 0;
			this.tailOverlap = /* @__PURE__ */ new Int16Array(0);
			this.currentWindowStartVideoMs = safeMs;
		} else if (this.totalSamples === 0) this.currentWindowStartVideoMs = safeMs;
	}
	reset(videoTimeMs = 0) {
		this.chunks = [];
		this.totalSamples = 0;
		this.tailOverlap = /* @__PURE__ */ new Int16Array(0);
		this.lastKnownVideoMs = Math.max(0, videoTimeMs);
		this.currentWindowStartVideoMs = this.lastKnownVideoMs;
		this.lastClockSyncPerfMs = performance.now();
		this.paused = false;
	}
	/**
	* Pushes a 16-bit PCM ArrayBuffer frame. Returns an EmittedAudioWindow once stepSamples
	* have accumulated (and audio is above the silence floor), or null otherwise.
	*/
	pushPcm(buffer) {
		if (this.paused) return null;
		const incoming = new Int16Array(buffer.slice(0));
		if (incoming.length === 0) return null;
		if (this.totalSamples === 0) {
			const overlapMs = this.tailOverlap.length / this.sampleRate * 1e3;
			this.currentWindowStartVideoMs = Math.max(0, this.getEstimatedVideoMs() - overlapMs);
		}
		this.chunks.push(incoming);
		this.totalSamples += incoming.length;
		if (this.totalSamples < this.stepSamples) return null;
		const combinedLen = this.tailOverlap.length + this.totalSamples;
		const combined = new Int16Array(combinedLen);
		let offset = 0;
		if (this.tailOverlap.length > 0) {
			combined.set(this.tailOverlap, 0);
			offset = this.tailOverlap.length;
		}
		for (const chunk of this.chunks) {
			combined.set(chunk, offset);
			offset += chunk.length;
		}
		const keepCount = Math.min(this.overlapSamples, combined.length);
		this.tailOverlap = combined.slice(combined.length - keepCount);
		this.chunks = [];
		this.totalSamples = 0;
		const rms = computeInt16Rms(combined);
		const windowStartVideoMs = Math.round(this.currentWindowStartVideoMs);
		const durationSec = Number((combined.length / this.sampleRate).toFixed(2));
		if (rms < this.minRmsThreshold) return null;
		return {
			wavBase64: encodeInt16ToWavBase64(combined, this.sampleRate),
			windowStartVideoMs,
			durationSec,
			rms
		};
	}
};
function normalizeForDedupe(text) {
	return text.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "").trim();
}
/**
* Filters out lines that duplicate or are tiny trailing overlaps of recently captured lines.
*/
function isDuplicateLiveLine(candidateOriginal, recentOriginals) {
	const norm = normalizeForDedupe(candidateOriginal);
	if (!norm || norm.length < 2) return true;
	for (const prev of recentOriginals.slice(-5)) {
		const prevNorm = normalizeForDedupe(prev);
		if (!prevNorm) continue;
		if (norm === prevNorm) return true;
		if (prevNorm.includes(norm) && norm.length <= prevNorm.length) return true;
	}
	return false;
}
// extension/offscreen.ts
var mediaStream = null;
var audioContext = null;
var sourceNode = null;
var workletNode = null;
var filterNodes = [];
var windowBuffer = null;
var isActive = false;
var isProcessingQueue = false;
var pendingWindows = [];
var currentApiKey = "";
var currentTargetLanguage = "English";
var currentTrackTitle = "";
var currentTabId;
var recentFinalLines = [];
function relayToTab(payload) {
	chrome.runtime.sendMessage({
		...payload,
		tabId: currentTabId
	}).catch(() => {});
}
function emitLog(stage, level, message, detail) {
	relayToTab({
		type: "LYRICLENS_DEBUG_LOG",
		entry: {
			id: `ext-log-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
			ts: Date.now(),
			stage,
			level,
			message,
			detail
		}
	});
}
async function drainWindowQueue() {
	if (isProcessingQueue || !isActive) return;
	isProcessingQueue = true;
	try {
		while (isActive && pendingWindows.length > 0) {
			const win = pendingWindows.shift();
			const tsLabel = formatTimestamp(win.windowStartVideoMs);
			relayToTab({
				type: "LYRICLENS_LIVE_INTERIM",
				text: `Transcribing & translating vocals (${tsLabel})...`
			});
			emitLog("gemini", "info", `Sending ${win.durationSec}s vocal WAV @ ${tsLabel}`, `RMS ${win.rms.toFixed(4)} · ${Math.round(win.wavBase64.length / 1024)} KB`);
			try {
				const result = await transcribeLiveAudioChunkInExtension({
					apiKey: currentApiKey,
					audioBase64: win.wavBase64,
					targetLanguage: currentTargetLanguage,
					trackTitle: currentTrackTitle,
					previousLines: recentFinalLines.slice(-4),
					durationSec: win.durationSec
				});
				if (!isActive) return;
				if (result.lines.length > 0) {
					let emittedCount = 0;
					let dedupedCount = 0;
					for (const item of result.lines) {
						if (isDuplicateLiveLine(item.original, recentFinalLines)) {
							dedupedCount++;
							continue;
						}
						recentFinalLines.push(item.original);
						emittedCount++;
						const startTimeMs = Math.max(0, Math.round(win.windowStartVideoMs + item.offsetSec * 1e3));
						relayToTab({
							type: "LYRICLENS_LIVE_FINAL",
							line: {
								id: `ext-live-${startTimeMs}-${Math.random().toString(36).slice(2, 6)}`,
								startTimeMs,
								original: item.original,
								pronunciation: item.pronunciation,
								translation: item.translation,
								isFinal: true
							},
							detectedLanguage: result.detectedLanguage,
							pronunciationSystem: result.pronunciationSystem
						});
					}
					emitLog("gemini", "success", `Captured ${emittedCount} line(s) @ ${tsLabel}${dedupedCount ? ` (${dedupedCount} overlap skipped)` : ""}`, `${result.usedModel} · ${result.latencyMs}ms · ${result.detectedLanguage}`);
					relayToTab({
						type: "LYRICLENS_LIVE_INTERIM",
						text: ""
					});
				} else {
					emitLog("gemini", "info", `Instrumental / no singing vocals @ ${tsLabel}`, `${result.usedModel} · ${result.latencyMs}ms`);
					relayToTab({
						type: "LYRICLENS_LIVE_INTERIM",
						text: `Instrumental / waiting for vocals (${tsLabel})...`
					});
				}
			} catch (err) {
				if (!isActive) return;
				const msg = err instanceof Error ? err.message : String(err);
				emitLog("gemini", "error", `Chunk @ ${tsLabel} failed`, msg);
				if (msg.includes("API_KEY_INVALID") || msg.includes("PERMISSION_DENIED")) {
					relayToTab({
						type: "LYRICLENS_LIVE_STATUS",
						status: "error",
						error: msg
					});
					stopTabCapture();
					return;
				}
				relayToTab({
					type: "LYRICLENS_LIVE_INTERIM",
					text: `Listening for next vocal phrase (${tsLabel})...`
				});
			}
		}
	} finally {
		isProcessingQueue = false;
	}
}
async function startTabCapture(params) {
	stopTabCapture();
	isActive = true;
	currentApiKey = params.apiKey;
	currentTargetLanguage = params.targetLanguage || "English";
	currentTrackTitle = params.trackTitle || "";
	currentTabId = params.tabId;
	recentFinalLines = [];
	pendingWindows = [];
	const initialMs = typeof params.videoTimeMs === "number" ? params.videoTimeMs : 0;
	windowBuffer = new RollingPcmWindowBuffer({
		stepSec: 4.5,
		overlapSec: 1,
		minRmsThreshold: .004,
		initialVideoMs: initialMs
	});
	relayToTab({
		type: "LYRICLENS_LIVE_STATUS",
		status: "connecting"
	});
	emitLog("audio", "info", "Starting Chrome MV3 digital Tab Audio capture", `Anchored at ${formatTimestamp(initialMs)} · Target: ${currentTargetLanguage}`);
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
		if (!isActive || !windowBuffer) return;
		const readyWindow = windowBuffer.pushPcm(event.data);
		if (readyWindow) {
			if (pendingWindows.length >= 2) {
				const dropped = pendingWindows.shift();
				if (dropped) emitLog("audio", "warn", `Dropped backlog window @ ${formatTimestamp(dropped.windowStartVideoMs)} to keep sync`);
			}
			pendingWindows.push(readyWindow);
			drainWindowQueue();
		}
	};
	filterNodes = connectWithVocalFilter(audioContext, sourceNode, workletNode);
	emitLog("audio", "success", "Tab audio pipeline active (Vocal-EQ 140Hz–7.2kHz -> 5.5s WAV)", `Sample rate ${audioContext.sampleRate} Hz · Song: ${currentTrackTitle || "Unknown"}`);
	relayToTab({
		type: "LYRICLENS_LIVE_STATUS",
		status: "listening"
	});
	relayToTab({
		type: "LYRICLENS_LIVE_INTERIM",
		text: "Listening for singing vocals (5.5s rolling window)..."
	});
}
function stopTabCapture() {
	const wasActive = isActive;
	isActive = false;
	pendingWindows = [];
	windowBuffer = null;
	for (const node of filterNodes) try {
		node.disconnect();
	} catch {}
	filterNodes = [];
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
	if (wasActive) emitLog("audio", "info", "Tab audio capture stopped");
	relayToTab({
		type: "LYRICLENS_LIVE_INTERIM",
		text: ""
	});
	relayToTab({
		type: "LYRICLENS_LIVE_STATUS",
		status: "idle"
	});
}
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
	if (message?.type === "LYRICLENS_OFFSCREEN_START") {
		startTabCapture(message).then(() => sendResponse({ ok: true })).catch((err) => {
			const msg = err instanceof Error ? err.message : String(err);
			emitLog("audio", "error", "Tab audio capture error", msg);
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
	if (message?.type === "LYRICLENS_OFFSCREEN_CLOCK") {
		if (isActive && windowBuffer && typeof message.videoTimeMs === "number") {
			windowBuffer.syncClock(message.videoTimeMs, Boolean(message.paused));
			if (typeof message.trackTitle === "string" && message.trackTitle) currentTrackTitle = message.trackTitle;
			if (typeof message.targetLanguage === "string" && message.targetLanguage) currentTargetLanguage = message.targetLanguage;
		}
		sendResponse({ ok: true });
		return false;
	}
	return false;
});
