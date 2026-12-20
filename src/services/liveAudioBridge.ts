import {
  RollingPcmWindowBuffer,
  connectWithVocalFilter,
  isDuplicateLiveLine,
  type EmittedAudioWindow,
} from '../shared/liveAudioWindow.ts';
import { formatTimestamp } from '../shared/lrcParser.ts';
import type { AnnotatedLine, LiveDebugLogEntry, LiveSessionStatus } from '../shared/types.ts';
import { transcribeLiveAudioChunk } from './apiClient.ts';

export type LiveAudioInputSource = 'tab-audio' | 'media-element' | 'microphone';

export interface LiveAudioBridgeCallbacks {
  onStatusChange: (status: LiveSessionStatus, error?: string, reconnectCount?: number) => void;
  onInterimText: (text: string) => void;
  onFinalizedLine: (
    line: AnnotatedLine,
    meta?: { detectedLanguage: string; pronunciationSystem: string }
  ) => void;
  onAudioLevel?: (rms: number) => void;
  onDebugLog?: (entry: LiveDebugLogEntry) => void;
}

export interface LiveStartOptions {
  mediaElement?: HTMLMediaElement | null;
  trackTitle?: string;
  getVideoTimeMs?: () => number;
  getIsPaused?: () => boolean;
}

/**
 * Rolling vocal-focused multimodal audio bridge for Web Preview:
 * - Captures direct browser tab / player audio (YouTube, Spotify, etc. via getDisplayMedia),
 *   local HTMLMediaElement, or optional microphone.
 * - Filters ONLY the analysis branch with vocal-presence EQ (140Hz HPF, +5dB @ 1.8kHz, 7.2kHz LPF).
 * - Buffers overlapping 5.5s WAV windows anchored to the real player clock and calls
 *   POST /api/live/transcribe-chunk for simultaneous transcription + pronunciation + translation.
 */
export class LiveAudioBridge {
  private audioCtx: AudioContext | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private captureStream: MediaStream | null = null;
  private mediaSourceNode: MediaStreamAudioSourceNode | MediaElementAudioSourceNode | null = null;
  private filterNodes: AudioNode[] = [];
  private windowBuffer: RollingPcmWindowBuffer | null = null;
  private clockTimer: number | null = null;

  private isRunning = false;
  private isDraining = false;
  private pendingWindows: EmittedAudioWindow[] = [];
  private recentFinalLines: string[] = [];
  private targetLanguage = 'English';
  private modelPreference = 'auto';
  private trackTitle = '';
  private getVideoTimeMs?: () => number;
  private getIsPaused?: () => boolean;
  private callbacks: LiveAudioBridgeCallbacks;

  private static elementSourceCache = new WeakMap<
    HTMLMediaElement,
    { ctx: AudioContext; source: MediaElementAudioSourceNode }
  >();

  constructor(callbacks: LiveAudioBridgeCallbacks) {
    this.callbacks = callbacks;
  }

  private emitLog(
    stage: LiveDebugLogEntry['stage'],
    level: LiveDebugLogEntry['level'],
    message: string,
    detail?: string
  ): void {
    this.callbacks.onDebugLog?.({
      id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      ts: Date.now(),
      stage,
      level,
      message,
      detail,
    });
  }

  setTargetLanguage(lang: string): void {
    this.targetLanguage = lang;
  }

  setModelPreference(model: string): void {
    this.modelPreference = model;
  }

  setTrackTitle(title: string): void {
    this.trackTitle = title;
  }

  async start(
    sourceType: LiveAudioInputSource,
    targetLanguage: string,
    options?: LiveStartOptions | HTMLMediaElement | null
  ): Promise<void> {
    this.stop();
    this.isRunning = true;
    this.recentFinalLines = [];
    this.pendingWindows = [];
    this.targetLanguage = targetLanguage;

    const opts: LiveStartOptions =
      options && 'tagName' in options ? { mediaElement: options } : (options ?? {});

    this.trackTitle = opts.trackTitle || '';
    this.getVideoTimeMs = opts.getVideoTimeMs;
    this.getIsPaused = opts.getIsPaused;

    const initialVideoMs = this.getVideoTimeMs ? this.getVideoTimeMs() : 0;
    this.windowBuffer = new RollingPcmWindowBuffer({
      stepSec: 4.5,
      overlapSec: 1.0,
      minRmsThreshold: 0.004,
      initialVideoMs,
    });

    this.callbacks.onStatusChange('connecting', undefined, 0);
    this.emitLog(
      'audio',
      'info',
      `Starting Live Capture (${sourceType === 'tab-audio' ? 'Browser Tab / Player Audio' : sourceType === 'media-element' ? 'Local Audio Player' : 'Microphone'})`,
      `Anchored at ${formatTimestamp(initialVideoMs)} · Target: ${targetLanguage}`
    );

    try {
      await this.setupAudioPipeline(sourceType, opts.mediaElement);
      this.startClockSync();
      this.callbacks.onStatusChange('listening', undefined, 0);
      this.callbacks.onInterimText('Listening for singing vocals (5.5s rolling vocal window)...');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to start live audio capture.';
      this.emitLog('audio', 'error', 'Audio capture failed to start', msg);
      this.stop();
      this.callbacks.onStatusChange('error', msg, 0);
    }
  }

  private startClockSync(): void {
    if (this.clockTimer) window.clearInterval(this.clockTimer);
    this.clockTimer = window.setInterval(() => {
      if (!this.isRunning || !this.windowBuffer) return;
      const ms = this.getVideoTimeMs ? this.getVideoTimeMs() : undefined;
      const paused = this.getIsPaused ? this.getIsPaused() : false;
      if (typeof ms === 'number' && Number.isFinite(ms)) {
        this.windowBuffer.syncClock(ms, paused);
      }
    }, 500);
  }

  private async setupAudioPipeline(
    sourceType: LiveAudioInputSource,
    mediaElement?: HTMLMediaElement | null
  ): Promise<void> {
    if (sourceType === 'tab-audio') {
      if (!navigator.mediaDevices?.getDisplayMedia) {
        throw new Error('This browser does not support capturing tab/system audio.');
      }
      const displayStream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        } as MediaTrackConstraints,
      });

      // Immediately release video tracks — we only want pure digital tab/player audio
      for (const vt of displayStream.getVideoTracks()) {
        vt.stop();
        displayStream.removeTrack(vt);
      }

      const audioTracks = displayStream.getAudioTracks();
      if (audioTracks.length === 0) {
        throw new Error(
          'No tab audio track shared. Select a YouTube/Spotify Chrome tab and enable "Also share tab audio".'
        );
      }

      audioTracks[0].addEventListener('ended', () => {
        if (this.isRunning) {
          this.emitLog('audio', 'warn', 'Shared browser tab audio stream ended');
          this.stop();
          this.callbacks.onStatusChange('idle');
        }
      });

      this.captureStream = displayStream;
      this.audioCtx = new AudioContext();
      this.mediaSourceNode = this.audioCtx.createMediaStreamSource(displayStream);
      this.emitLog(
        'audio',
        'success',
        `Connected tab audio: "${audioTracks[0].label || 'Browser Tab'}"`,
        `Sample rate ${this.audioCtx.sampleRate} Hz -> 16 kHz Vocal-EQ WAV`
      );
    } else if (sourceType === 'microphone') {
      this.captureStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          channelCount: 1,
        },
        video: false,
      });
      this.audioCtx = new AudioContext();
      this.mediaSourceNode = this.audioCtx.createMediaStreamSource(this.captureStream);
      this.emitLog('audio', 'success', 'Connected microphone input', `Sample rate ${this.audioCtx.sampleRate} Hz`);
    } else {
      if (!mediaElement) {
        throw new Error('No playable local audio element found.');
      }
      const cached = LiveAudioBridge.elementSourceCache.get(mediaElement);
      if (cached) {
        this.audioCtx = cached.ctx;
        this.mediaSourceNode = cached.source;
      } else {
        this.audioCtx = new AudioContext();
        this.mediaSourceNode = this.audioCtx.createMediaElementSource(mediaElement);
        this.mediaSourceNode.connect(this.audioCtx.destination);
        LiveAudioBridge.elementSourceCache.set(mediaElement, {
          ctx: this.audioCtx,
          source: this.mediaSourceNode,
        });
      }
      if (this.audioCtx.state === 'suspended') {
        await this.audioCtx.resume();
      }
      this.emitLog('audio', 'success', 'Connected local media element audio');
    }

    await this.audioCtx.audioWorklet.addModule('/pcm-worklet.js');
    this.workletNode = new AudioWorkletNode(this.audioCtx, 'lyriclens-pcm-processor');

    this.workletNode.port.onmessage = (event: MessageEvent<ArrayBuffer>) => {
      if (!this.isRunning || !this.windowBuffer) return;
      const pcmBuf = event.data;

      if (this.callbacks.onAudioLevel) {
        const samples = new Int16Array(pcmBuf);
        let sum = 0;
        for (let i = 0; i < samples.length; i += 4) {
          const n = samples[i] / 32768;
          sum += n * n;
        }
        const rms = Math.sqrt(sum / Math.max(1, samples.length / 4));
        this.callbacks.onAudioLevel(Math.min(1, rms * 3.5));
      }

      const readyWindow = this.windowBuffer.pushPcm(pcmBuf);
      if (readyWindow) {
        if (this.pendingWindows.length >= 2) {
          const dropped = this.pendingWindows.shift();
          if (dropped) {
            this.emitLog(
              'audio',
              'warn',
              `Dropped backlog window @ ${formatTimestamp(dropped.windowStartVideoMs)} to stay live`
            );
          }
        }
        this.pendingWindows.push(readyWindow);
        void this.drainWindowQueue();
      }
    };

    this.filterNodes = connectWithVocalFilter(
      this.audioCtx,
      this.mediaSourceNode,
      this.workletNode
    );
  }

  private async drainWindowQueue(): Promise<void> {
    if (this.isDraining || !this.isRunning) return;
    this.isDraining = true;

    try {
      while (this.isRunning && this.pendingWindows.length > 0) {
        const win = this.pendingWindows.shift()!;
        const tsLabel = formatTimestamp(win.windowStartVideoMs);
        this.callbacks.onInterimText(`Transcribing & translating vocals (${tsLabel})...`);
        this.emitLog(
          'gemini',
          'info',
          `Sending ${win.durationSec}s vocal WAV @ ${tsLabel}`,
          `RMS ${win.rms.toFixed(4)} · ${Math.round(win.wavBase64.length / 1024)} KB base64`
        );

        try {
          const res = await transcribeLiveAudioChunk({
            audioBase64: win.wavBase64,
            targetLanguage: this.targetLanguage,
            trackTitle: this.trackTitle,
            previousLines: this.recentFinalLines.slice(-4),
            durationSec: win.durationSec,
            model: this.modelPreference,
          });

          if (!this.isRunning) return;

          if (res.lines.length > 0) {
            let emittedCount = 0;
            let dedupedCount = 0;
            for (const item of res.lines) {
              if (isDuplicateLiveLine(item.original, this.recentFinalLines)) {
                dedupedCount++;
                continue;
              }
              this.recentFinalLines.push(item.original);
              emittedCount++;

              const startTimeMs = Math.max(
                0,
                Math.round(win.windowStartVideoMs + item.offsetSec * 1000)
              );
              const line: AnnotatedLine = {
                id: `live-${startTimeMs}-${Math.random().toString(36).slice(2, 6)}`,
                startTimeMs,
                original: item.original,
                pronunciation: item.pronunciation,
                translation: item.translation,
                isFinal: true,
              };

              this.callbacks.onFinalizedLine(line, {
                detectedLanguage: res.detectedLanguage,
                pronunciationSystem: res.pronunciationSystem,
              });
            }
            this.emitLog(
              'gemini',
              'success',
              `Captured ${emittedCount} line(s) @ ${tsLabel}${dedupedCount ? ` (${dedupedCount} overlap skipped)` : ''}`,
              `${res.usedModel || 'gemini'} · ${res.latencyMs ?? 0}ms · ${res.detectedLanguage}`
            );
            this.callbacks.onInterimText('');
          } else {
            this.emitLog(
              'gemini',
              'info',
              `Instrumental / no singing vocals @ ${tsLabel}`,
              `${res.usedModel || 'gemini'} · ${res.latencyMs ?? 0}ms`
            );
            this.callbacks.onInterimText(`Instrumental / waiting for vocals (${tsLabel})...`);
          }
        } catch (err) {
          if (!this.isRunning) return;
          const msg = err instanceof Error ? err.message : String(err);
          this.emitLog('gemini', 'error', `Chunk @ ${tsLabel} failed`, msg);
          if (/API_KEY|PERMISSION_DENIED|GEMINI_API_KEY/i.test(msg)) {
            this.callbacks.onStatusChange('error', msg);
            this.stop();
            return;
          }
          this.callbacks.onInterimText(`Retrying on next vocal phrase (${tsLabel})...`);
        }
      }
    } finally {
      this.isDraining = false;
    }
  }

  stop(): void {
    this.isRunning = false;
    this.pendingWindows = [];
    this.windowBuffer = null;

    if (this.clockTimer) {
      window.clearInterval(this.clockTimer);
      this.clockTimer = null;
    }

    for (const node of this.filterNodes) {
      try {
        node.disconnect();
      } catch {
        // Ignore
      }
    }
    this.filterNodes = [];

    if (this.workletNode) {
      try {
        this.workletNode.disconnect();
      } catch {
        // Ignore
      }
      this.workletNode = null;
    }

    if (this.captureStream) {
      for (const track of this.captureStream.getTracks()) {
        track.stop();
      }
      this.captureStream = null;
      if (this.audioCtx) {
        void this.audioCtx.close().catch(() => {});
        this.audioCtx = null;
      }
      this.mediaSourceNode = null;
    }

    this.callbacks.onInterimText('');
    this.callbacks.onAudioLevel?.(0);
  }
}
