import { GoogleGenAI, Modality, type LiveServerMessage } from '@google/genai';
import {
  LIVE_SESSION_ROLLOVER_MS,
  LIVE_TRANSCRIPTION_MODEL,
} from '../src/shared/geminiSchemas.ts';
import type { AnnotatedLine } from '../src/shared/types.ts';
import { annotateSingleLineInExtension } from './geminiExtensionClient.ts';

let mediaStream: MediaStream | null = null;
let audioContext: AudioContext | null = null;
let sourceNode: MediaStreamAudioSourceNode | null = null;
let workletNode: AudioWorkletNode | null = null;
let liveSession: Awaited<ReturnType<GoogleGenAI['live']['connect']>> | null = null;
let rolloverTimer: number | null = null;

let isActive = false;
let currentApiKey = '';
let currentTargetLanguage = 'English';
let currentTabId: number | undefined;
let startedAtMs = 0;
let recentFinalLines: string[] = [];

function int16BufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function relayToTab(payload: Record<string, unknown>): void {
  chrome.runtime.sendMessage({ ...payload, tabId: currentTabId }).catch(() => {});
}

async function connectGeminiLiveSession(): Promise<void> {
  if (!isActive || !currentApiKey) return;

  const liveAi = new GoogleGenAI({
    apiKey: currentApiKey,
    apiVersion: 'v1beta',
  });

  liveSession = await liveAi.live.connect({
    model: LIVE_TRANSCRIPTION_MODEL,
    config: {
      responseModalities: [Modality.TEXT],
      inputAudioTranscription: {
        languageCodes: [], // Auto-detect singing/spoken language
      },
    },
    callbacks: {
      onopen: () => {
        relayToTab({ type: 'LYRICLENS_LIVE_STATUS', status: 'listening' });
      },
      onmessage: (message: LiveServerMessage) => {
        const content = message.serverContent as
          | {
              interimInputTranscription?: { text?: string };
              inputTranscription?: { text?: string };
            }
          | undefined;

        if (content?.interimInputTranscription?.text) {
          relayToTab({
            type: 'LYRICLENS_LIVE_INTERIM',
            text: content.interimInputTranscription.text,
          });
        }

        if (content?.inputTranscription?.text) {
          const text = content.inputTranscription.text.trim();
          if (text) {
            relayToTab({ type: 'LYRICLENS_LIVE_INTERIM', text: '' });
            void handleFinalizedLine(text);
          }
        }
      },
      onerror: (err: unknown) => {
        if (!isActive) return;
        const msg = err instanceof Error ? err.message : 'Gemini Live transcription error';
        relayToTab({ type: 'LYRICLENS_LIVE_STATUS', status: 'error', error: msg });
      },
      onclose: () => {
        if (isActive) {
          void rolloverLiveSession();
        }
      },
    },
  });

  // Schedule proactive session rollover before the 10-minute Live API ceiling
  if (rolloverTimer) window.clearTimeout(rolloverTimer);
  rolloverTimer = window.setTimeout(() => {
    if (isActive) {
      void rolloverLiveSession();
    }
  }, LIVE_SESSION_ROLLOVER_MS);
}

async function rolloverLiveSession(): Promise<void> {
  if (!isActive) return;
  relayToTab({ type: 'LYRICLENS_LIVE_STATUS', status: 'reconnecting' });
  try {
    liveSession?.close();
  } catch {
    // Ignore close errors
  }
  liveSession = null;
  await new Promise((r) => setTimeout(r, 350));
  if (isActive) {
    try {
      await connectGeminiLiveSession();
    } catch (err) {
      relayToTab({
        type: 'LYRICLENS_LIVE_STATUS',
        status: 'error',
        error: err instanceof Error ? err.message : 'Failed to reconnect Live session',
      });
    }
  }
}

async function handleFinalizedLine(originalText: string): Promise<void> {
  const previousTwo = recentFinalLines.slice(-2);
  recentFinalLines.push(originalText);

  const baseLine: AnnotatedLine = {
    id: `ext-live-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    startTimeMs: Math.max(0, Date.now() - startedAtMs),
    original: originalText,
    pronunciation: '',
    translation: '',
    isFinal: true,
  };

  // Emit raw finalized line immediately for low-latency feedback
  relayToTab({ type: 'LYRICLENS_LIVE_FINAL', line: baseLine });

  try {
    const annotated = await annotateSingleLineInExtension({
      apiKey: currentApiKey,
      line: originalText,
      previousLines: previousTwo,
      targetLanguage: currentTargetLanguage,
    });

    relayToTab({
      type: 'LYRICLENS_LIVE_FINAL',
      line: {
        ...baseLine,
        pronunciation: annotated.pronunciation,
        translation: annotated.translation,
      },
      detectedLanguage: annotated.detectedLanguage,
      pronunciationSystem: annotated.pronunciationSystem,
    });
  } catch {
    // Preserve raw transcribed line if annotation fails transiently
  }
}

async function startTabCapture(params: {
  streamId: string;
  apiKey: string;
  targetLanguage: string;
  tabId: number;
}): Promise<void> {
  stopTabCapture();

  isActive = true;
  currentApiKey = params.apiKey;
  currentTargetLanguage = params.targetLanguage || 'English';
  currentTabId = params.tabId;
  startedAtMs = Date.now();
  recentFinalLines = [];

  relayToTab({ type: 'LYRICLENS_LIVE_STATUS', status: 'connecting' });

  // Capture Chrome tab audio stream via MV3 streamId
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

  // CRITICAL: Reconnect captured tab audio to audioContext.destination so the user still hears the music!
  sourceNode.connect(audioContext.destination);

  // Load 16 kHz mono 16-bit PCM AudioWorklet processor
  const workletUrl = chrome.runtime.getURL('pcm-worklet.js');
  await audioContext.audioWorklet.addModule(workletUrl);
  workletNode = new AudioWorkletNode(audioContext, 'lyriclens-pcm-processor');

  workletNode.port.onmessage = (event: MessageEvent<ArrayBuffer>) => {
    if (!isActive || !liveSession) return;
    const base64Pcm = int16BufferToBase64(event.data);
    try {
      liveSession.sendRealtimeInput({
        audio: {
          data: base64Pcm,
          mimeType: 'audio/pcm;rate=16000',
        },
      });
    } catch {
      // Socket might be rolling over
    }
  };

  sourceNode.connect(workletNode);
  await connectGeminiLiveSession();
}

function stopTabCapture(): void {
  isActive = false;

  if (rolloverTimer) {
    window.clearTimeout(rolloverTimer);
    rolloverTimer = null;
  }

  try {
    liveSession?.close();
  } catch {
    // Ignore
  }
  liveSession = null;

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

  relayToTab({ type: 'LYRICLENS_LIVE_STATUS', status: 'idle' });
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'LYRICLENS_OFFSCREEN_START') {
    startTabCapture(message)
      .then(() => sendResponse({ ok: true }))
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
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

  return false;
});
