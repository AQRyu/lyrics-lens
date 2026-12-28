import {
  RollingPcmWindowBuffer,
  connectWithVocalFilter,
  isDuplicateLiveLine,
  type EmittedAudioWindow,
} from '../src/shared/liveAudioWindow.ts';
import { formatTimestamp } from '../src/shared/lrcParser.ts';
import { maskSecretText } from '../src/shared/secretMask.ts';
import type { AnnotatedLine, LiveDebugLogEntry } from '../src/shared/types.ts';
import { transcribeLiveAudioChunkInExtension } from './geminiExtensionClient.ts';

let mediaStream: MediaStream | null = null;
let audioContext: AudioContext | null = null;
let sourceNode: MediaStreamAudioSourceNode | null = null;
let workletNode: AudioWorkletNode | null = null;
let filterNodes: AudioNode[] = [];
let windowBuffer: RollingPcmWindowBuffer | null = null;

let isActive = false;
let isProcessingQueue = false;
let pendingWindows: EmittedAudioWindow[] = [];
let currentApiKey = '';
let currentTargetLanguage = 'English';
let currentTrackTitle = '';
let currentTabId: number | undefined;
let recentFinalLines: string[] = [];

function relayToTab(payload: Record<string, unknown>): void {
  chrome.runtime.sendMessage({ ...payload, tabId: currentTabId }).catch(() => {});
}

function emitLog(
  stage: LiveDebugLogEntry['stage'],
  level: LiveDebugLogEntry['level'],
  message: string,
  detail?: string
): void {
  const entry: LiveDebugLogEntry = {
    id: `ext-log-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    ts: Date.now(),
    stage,
    level,
    message,
    detail,
  };
  relayToTab({ type: 'LYRICLENS_DEBUG_LOG', entry });
}

async function drainWindowQueue(): Promise<void> {
  if (isProcessingQueue || !isActive) return;
  isProcessingQueue = true;

  try {
    while (isActive && pendingWindows.length > 0) {
      const win = pendingWindows.shift()!;
      const tsLabel = formatTimestamp(win.windowStartVideoMs);
      relayToTab({
        type: 'LYRICLENS_LIVE_INTERIM',
        text: `Transcribing & translating vocals (${tsLabel})...`,
      });
      emitLog(
        'gemini',
        'info',
        `Sending ${win.durationSec}s vocal WAV @ ${tsLabel}`,
        `RMS ${win.rms.toFixed(4)} · ${Math.round(win.wavBase64.length / 1024)} KB`
      );

      try {
        const result = await transcribeLiveAudioChunkInExtension({
          apiKey: currentApiKey,
          audioBase64: win.wavBase64,
          targetLanguage: currentTargetLanguage,
          trackTitle: currentTrackTitle,
          previousLines: recentFinalLines.slice(-4),
          durationSec: win.durationSec,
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

            const startTimeMs = Math.max(
              0,
              Math.round(win.windowStartVideoMs + item.offsetSec * 1000)
            );
            const line: AnnotatedLine = {
              id: `ext-live-${startTimeMs}-${Math.random().toString(36).slice(2, 6)}`,
              startTimeMs,
              original: item.original,
              pronunciation: item.pronunciation,
              translation: item.translation,
              isFinal: true,
            };

            relayToTab({
              type: 'LYRICLENS_LIVE_FINAL',
              line,
              detectedLanguage: result.detectedLanguage,
              pronunciationSystem: result.pronunciationSystem,
            });
          }
          emitLog(
            'gemini',
            'success',
            `Captured ${emittedCount} line(s) @ ${tsLabel}${dedupedCount ? ` (${dedupedCount} overlap skipped)` : ''}`,
            `${result.usedModel} · ${result.latencyMs}ms · ${result.detectedLanguage}`
          );
          relayToTab({ type: 'LYRICLENS_LIVE_INTERIM', text: '' });
        } else {
          emitLog(
            'gemini',
            'info',
            `Instrumental / no singing vocals @ ${tsLabel}`,
            `${result.usedModel} · ${result.latencyMs}ms`
          );
          relayToTab({
            type: 'LYRICLENS_LIVE_INTERIM',
            text: `Instrumental / waiting for vocals (${tsLabel})...`,
          });
        }
      } catch (err) {
        if (!isActive) return;
        const msg = maskSecretText(
          err instanceof Error ? err.message : String(err),
          [currentApiKey],
          320
        );
        emitLog('gemini', 'error', `Chunk @ ${tsLabel} failed`, msg);
        if (msg.includes('API_KEY_INVALID') || msg.includes('PERMISSION_DENIED')) {
          relayToTab({ type: 'LYRICLENS_LIVE_STATUS', status: 'error', error: msg });
          stopTabCapture();
          return;
        }
        relayToTab({
          type: 'LYRICLENS_LIVE_INTERIM',
          text: `Listening for next vocal phrase (${tsLabel})...`,
        });
      }
    }
  } finally {
    isProcessingQueue = false;
  }
}

async function startTabCapture(params: {
  streamId: string;
  apiKey: string;
  targetLanguage: string;
  tabId: number;
  trackTitle?: string;
  videoTimeMs?: number;
}): Promise<void> {
  stopTabCapture();

  isActive = true;
  currentApiKey = params.apiKey;
  currentTargetLanguage = params.targetLanguage || 'English';
  currentTrackTitle = params.trackTitle || '';
  currentTabId = params.tabId;
  recentFinalLines = [];
  pendingWindows = [];

  const initialMs = typeof params.videoTimeMs === 'number' ? params.videoTimeMs : 0;
  windowBuffer = new RollingPcmWindowBuffer({
    stepSec: 4.5,
    overlapSec: 1.0,
    minRmsThreshold: 0.004,
    initialVideoMs: initialMs,
  });

  relayToTab({ type: 'LYRICLENS_LIVE_STATUS', status: 'connecting' });
  emitLog(
    'audio',
    'info',
    'Starting Chrome MV3 digital Tab Audio capture',
    `Anchored at ${formatTimestamp(initialMs)} · Target: ${currentTargetLanguage}`
  );

  // Strictly capture Chrome tab audio stream via MV3 streamId (never microphone)
  const constraints = {
    audio: {
      mandatory: {
        chromeMediaSource: 'tab',
        chromeMediaSourceId: params.streamId,
      },
    },
    video: false,
  } as unknown as MediaStreamConstraints;

  mediaStream = await navigator.mediaDevices.getUserMedia(constraints);
  audioContext = new AudioContext();
  sourceNode = audioContext.createMediaStreamSource(mediaStream);

  // CRITICAL: Reconnect raw captured tab audio to speakers untouched
  sourceNode.connect(audioContext.destination);

  // Load 16 kHz mono 16-bit PCM AudioWorklet on the vocal-focused analysis branch
  const workletUrl = chrome.runtime.getURL('pcm-worklet.js');
  await audioContext.audioWorklet.addModule(workletUrl);
  workletNode = new AudioWorkletNode(audioContext, 'lyriclens-pcm-processor');

  workletNode.port.onmessage = (event: MessageEvent<ArrayBuffer>) => {
    if (!isActive || !windowBuffer) return;
    const readyWindow = windowBuffer.pushPcm(event.data);
    if (readyWindow) {
      if (pendingWindows.length >= 2) {
        const dropped = pendingWindows.shift();
        if (dropped) {
          emitLog(
            'audio',
            'warn',
            `Dropped backlog window @ ${formatTimestamp(dropped.windowStartVideoMs)} to keep sync`
          );
        }
      }
      pendingWindows.push(readyWindow);
      void drainWindowQueue();
    }
  };

  filterNodes = connectWithVocalFilter(audioContext, sourceNode, workletNode);
  emitLog(
    'audio',
    'success',
    'Tab audio pipeline active (Vocal-EQ 140Hz–7.2kHz -> 5.5s WAV)',
    `Sample rate ${audioContext.sampleRate} Hz · Song: ${currentTrackTitle || 'Unknown'}`
  );
  relayToTab({ type: 'LYRICLENS_LIVE_STATUS', status: 'listening' });
  relayToTab({ type: 'LYRICLENS_LIVE_INTERIM', text: 'Listening for singing vocals (5.5s rolling window)...' });
}

function stopTabCapture(): void {
  const wasActive = isActive;
  isActive = false;
  currentApiKey = '';
  pendingWindows = [];
  windowBuffer = null;

  for (const node of filterNodes) {
    try {
      node.disconnect();
    } catch {
      // Ignore
    }
  }
  filterNodes = [];

  try {
    workletNode?.disconnect();
    sourceNode?.disconnect();
  } catch {
    // Ignore
  }
  workletNode = null;
  sourceNode = null;

  if (mediaStream) {
    for (const track of mediaStream.getTracks()) {
      track.stop();
    }
    mediaStream = null;
  }

  if (audioContext) {
    void audioContext.close().catch(() => {});
    audioContext = null;
  }

  if (wasActive) {
    emitLog('audio', 'info', 'Tab audio capture stopped');
  }
  relayToTab({ type: 'LYRICLENS_LIVE_INTERIM', text: '' });
  relayToTab({ type: 'LYRICLENS_LIVE_STATUS', status: 'idle' });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || sender.tab) {
    return false;
  }

  if (message?.type === 'LYRICLENS_OFFSCREEN_START') {
    startTabCapture(message)
      .then(() => sendResponse({ ok: true }))
      .catch((err) => {
        const msg = maskSecretText(
          err instanceof Error ? err.message : String(err),
          [currentApiKey, typeof message?.apiKey === 'string' ? message.apiKey : ''],
          320
        );
        emitLog('audio', 'error', 'Tab audio capture error', msg);
        relayToTab({ type: 'LYRICLENS_LIVE_STATUS', status: 'error', error: msg });
        stopTabCapture();
        sendResponse({ ok: false, error: msg });
      });
    return true;
  }

  if (message?.type === 'LYRICLENS_OFFSCREEN_STOP') {
    stopTabCapture();
    sendResponse({ ok: true });
    return false;
  }

  if (message?.type === 'LYRICLENS_OFFSCREEN_CLOCK') {
    if (isActive && windowBuffer && typeof message.videoTimeMs === 'number') {
      windowBuffer.syncClock(message.videoTimeMs, Boolean(message.paused));
      if (typeof message.trackTitle === 'string' && message.trackTitle) {
        currentTrackTitle = message.trackTitle;
      }
      if (typeof message.targetLanguage === 'string' && message.targetLanguage) {
        currentTargetLanguage = message.targetLanguage;
      }
    }
    sendResponse({ ok: true });
    return false;
  }

  return false;
});
