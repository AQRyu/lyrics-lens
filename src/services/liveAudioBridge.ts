import { LIVE_SESSION_ROLLOVER_MS } from '../shared/geminiSchemas.ts';
import { generateLocalPinyinLine } from '../shared/localPronunciation.ts';
import type { AnnotatedLine, LiveSessionStatus } from '../shared/types.ts';
import { annotateSingleLiveLine } from './apiClient.ts';

export type LiveAudioInputSource = 'microphone' | 'media-element';

export interface LiveAudioBridgeCallbacks {
  onStatusChange: (status: LiveSessionStatus, error?: string, reconnectCount?: number) => void;
  onInterimText: (text: string) => void;
  onFinalizedLine: (
    line: AnnotatedLine,
    meta?: { detectedLanguage: string; pronunciationSystem: string }
  ) => void;
  onAudioLevel?: (rms: number) => void;
}

function int16BufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/**
 * Streams 16 kHz mono 16-bit PCM audio from either the user's microphone or a playing
 * HTMLMediaElement via AudioWorkletNode -> WebSocket (/ws/transcribe-live) -> gemini-3.5-transcribe-live.
 * Reconnects proactively before the 10-minute Live API session limit and annotates finalized lines
 * with the previous 2 lines of lyrical context via gemini-4-hydrogen.
 */
export class LiveAudioBridge {
  private ws: WebSocket | null = null;
  private audioCtx: AudioContext | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private micStream: MediaStream | null = null;
  private mediaSourceNode: MediaStreamAudioSourceNode | MediaElementAudioSourceNode | null = null;
  private rolloverTimer: number | null = null;
  private isRunning = false;
  private reconnectCount = 0;
  private startedAtMs = 0;
  private recentFinalLines: string[] = [];
  private targetLanguage = 'English';
  private modelPreference = 'auto';
  private callbacks: LiveAudioBridgeCallbacks;

  // Keep MediaElementAudioSourceNode cached per element since createMediaElementSource can only be called once
  private static elementSourceCache = new WeakMap<
    HTMLMediaElement,
    { ctx: AudioContext; source: MediaElementAudioSourceNode }
  >();

  constructor(callbacks: LiveAudioBridgeCallbacks) {
    this.callbacks = callbacks;
  }

  setTargetLanguage(lang: string): void {
    this.targetLanguage = lang;
  }

  setModelPreference(model: string): void {
    this.modelPreference = model;
  }

  async start(
    sourceType: LiveAudioInputSource,
    targetLanguage: string,
    mediaElement?: HTMLMediaElement | null
  ): Promise<void> {
    this.stop();
    this.isRunning = true;
    this.reconnectCount = 0;
    this.recentFinalLines = [];
    this.targetLanguage = targetLanguage;
    this.startedAtMs = Date.now();
    this.callbacks.onStatusChange('connecting', undefined, 0);

    try {
      await this.setupAudioPipeline(sourceType, mediaElement);
      await this.openWebSocket();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to start live audio listening.';
      this.stop();
      this.callbacks.onStatusChange('error', msg, this.reconnectCount);
    }
  }

  private async setupAudioPipeline(
    sourceType: LiveAudioInputSource,
    mediaElement?: HTMLMediaElement | null
  ): Promise<void> {
    if (sourceType === 'microphone') {
      this.micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          channelCount: 1,
        },
      });
      this.audioCtx = new AudioContext();
      await this.audioCtx.audioWorklet.addModule('/pcm-worklet.js');
      const source = this.audioCtx.createMediaStreamSource(this.micStream);
      this.mediaSourceNode = source;

      this.workletNode = new AudioWorkletNode(this.audioCtx, 'lyriclens-pcm-processor');
      this.workletNode.port.onmessage = (event: MessageEvent<ArrayBuffer>) => {
        this.handlePcmChunk(event.data);
      };
      source.connect(this.workletNode);
      // Do NOT connect mic directly to destination to avoid acoustic feedback
      return;
    }

    // Media element capture: ALWAYS keep audio routed to audioContext.destination so user hears the music
    if (!mediaElement) {
      throw new Error('No media player element available for live capture.');
    }

    const existing = LiveAudioBridge.elementSourceCache.get(mediaElement);
    if (existing) {
      this.audioCtx = existing.ctx;
      this.mediaSourceNode = existing.source;
      if (this.audioCtx.state === 'suspended') {
        await this.audioCtx.resume();
      }
    } else {
      const ctx = new AudioContext();
      const source = ctx.createMediaElementSource(mediaElement);
      // Critical passthrough so music continues playing cleanly to speakers
      source.connect(ctx.destination);
      LiveAudioBridge.elementSourceCache.set(mediaElement, { ctx, source });
      this.audioCtx = ctx;
      this.mediaSourceNode = source;
    }

    await this.audioCtx.audioWorklet.addModule('/pcm-worklet.js');
    this.workletNode = new AudioWorkletNode(this.audioCtx, 'lyriclens-pcm-processor');
    this.workletNode.port.onmessage = (event: MessageEvent<ArrayBuffer>) => {
      this.handlePcmChunk(event.data);
    };
    this.mediaSourceNode.connect(this.workletNode);
  }

  private handlePcmChunk(buffer: ArrayBuffer): void {
    if (!this.isRunning) return;

    // Compute simple RMS meter level for subtle audio activity bar
    if (this.callbacks.onAudioLevel) {
      const samples = new Int16Array(buffer);
      let sumSq = 0;
      for (let i = 0; i < samples.length; i += 4) {
        const norm = samples[i] / 32768;
        sumSq += norm * norm;
      }
      const rms = Math.sqrt(sumSq / Math.max(1, samples.length / 4));
      this.callbacks.onAudioLevel(Math.min(1, rms * 3.5));
    }

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      const base64 = int16BufferToBase64(buffer);
      this.ws.send(JSON.stringify({ type: 'audio', data: base64 }));
    }
  }

  private openWebSocket(): Promise<void> {
    return new Promise((resolve, reject) => {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${protocol}//${window.location.host}/ws/transcribe-live`;
      const ws = new WebSocket(wsUrl);
      this.ws = ws;
      let settled = false;

      ws.onopen = () => {
        this.scheduleRollover();
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data) as {
            type: string;
            status?: LiveSessionStatus;
            text?: string;
            message?: string;
          };

          if (msg.type === 'status' && msg.status) {
            this.callbacks.onStatusChange(msg.status, undefined, this.reconnectCount);
          } else if (msg.type === 'interim' && typeof msg.text === 'string') {
            this.callbacks.onInterimText(msg.text);
          } else if (msg.type === 'final' && typeof msg.text === 'string') {
            const finalized = msg.text.trim();
            if (finalized) {
              this.callbacks.onInterimText('');
              void this.processFinalizedLine(finalized);
            }
          } else if (msg.type === 'error') {
            this.callbacks.onStatusChange('error', msg.message || 'Live transcription error', this.reconnectCount);
          } else if (msg.type === 'closed' && this.isRunning) {
            void this.rolloverSession();
          }
        } catch {
          // Ignore invalid JSON frames
        }
      };

      ws.onerror = () => {
        if (!settled) {
          settled = true;
          reject(new Error('Failed to connect to live transcription WebSocket.'));
        }
      };

      ws.onclose = () => {
        if (this.isRunning && this.ws === ws) {
          void this.rolloverSession();
        }
      };
    });
  }

  private scheduleRollover(): void {
    if (this.rolloverTimer) {
      window.clearTimeout(this.rolloverTimer);
    }
    // Proactively reconnect at 9m 15s before Gemini Live's 10-minute session cap
    this.rolloverTimer = window.setTimeout(() => {
      if (this.isRunning) {
        void this.rolloverSession();
      }
    }, LIVE_SESSION_ROLLOVER_MS);
  }

  private async rolloverSession(): Promise<void> {
    if (!this.isRunning) return;
    this.reconnectCount += 1;
    this.callbacks.onStatusChange('reconnecting', undefined, this.reconnectCount);
    const oldWs = this.ws;
    this.ws = null;
    try {
      oldWs?.close();
    } catch {
      // Ignore
    }

    await new Promise((r) => setTimeout(r, 350));
    if (!this.isRunning) return;

    try {
      await this.openWebSocket();
    } catch (err) {
      this.callbacks.onStatusChange(
        'error',
        err instanceof Error ? err.message : 'Reconnect failed.',
        this.reconnectCount
      );
    }
  }

  private async processFinalizedLine(originalText: string): Promise<void> {
    const id = `live-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const startTimeMs = Math.max(0, Date.now() - this.startedAtMs);
    const previousTwo = this.recentFinalLines.slice(-2);
    this.recentFinalLines.push(originalText);

    // Emit line immediately (with instant local Pinyin for Chinese) so the overlay has zero perceived latency
    const instantPinyin = generateLocalPinyinLine(originalText);
    const baseLine: AnnotatedLine = {
      id,
      startTimeMs,
      original: originalText,
      pronunciation: instantPinyin,
      translation: '',
      isFinal: true,
    };
    this.callbacks.onFinalizedLine(baseLine);

    try {
      const annotation = await annotateSingleLiveLine({
        line: originalText,
        previousLines: previousTwo,
        targetLanguage: this.targetLanguage,
        model: this.modelPreference,
      });

      this.callbacks.onFinalizedLine(
        {
          ...baseLine,
          pronunciation: annotation.pronunciation?.trim() || instantPinyin,
          translation: annotation.translation,
        },
        {
          detectedLanguage: annotation.detectedLanguage,
          pronunciationSystem: annotation.pronunciationSystem,
        }
      );
    } catch {
      // Keep original transcribed line (and any local Pinyin) visible even if annotation call fails
    }
  }

  stop(): void {
    this.isRunning = false;
    if (this.rolloverTimer) {
      window.clearTimeout(this.rolloverTimer);
      this.rolloverTimer = null;
    }

    if (this.ws) {
      const socket = this.ws;
      this.ws = null;
      try {
        socket.close();
      } catch {
        // Ignore
      }
    }

    if (this.workletNode) {
      try {
        this.mediaSourceNode?.disconnect(this.workletNode);
      } catch {
        // Ignore
      }
      try {
        this.workletNode.disconnect();
      } catch {
        // Ignore
      }
      this.workletNode = null;
    }

    if (this.micStream) {
      for (const track of this.micStream.getTracks()) {
        track.stop();
      }
      this.micStream = null;
      if (this.audioCtx) {
        void this.audioCtx.close().catch(() => {});
        this.audioCtx = null;
      }
    }

    this.mediaSourceNode = null;
    this.callbacks.onAudioLevel?.(0);
    this.callbacks.onInterimText('');
    this.callbacks.onStatusChange('idle', undefined, this.reconnectCount);
  }
}
