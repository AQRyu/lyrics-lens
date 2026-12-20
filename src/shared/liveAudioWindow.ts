/**
 * Shared vocal-focused Web Audio filter chain, rolling overlapping WAV window buffer,
 * and deduplication helpers for Mode B Live Capture (used in both Web Preview & Chrome Extension).
 */

export interface EmittedAudioWindow {
  wavBase64: string;
  windowStartVideoMs: number;
  durationSec: number;
  rms: number;
}

/**
 * Connects a Web Audio source node into a vocal-presence bandpass chain before feeding
 * the PCM AudioWorkletNode. Does NOT affect the raw passthrough to audioCtx.destination.
 */
export function connectWithVocalFilter(
  audioCtx: AudioContext,
  sourceNode: AudioNode,
  workletNode: AudioWorkletNode
): AudioNode[] {
  const highPass = audioCtx.createBiquadFilter();
  highPass.type = 'highpass';
  highPass.frequency.value = 140;
  highPass.Q.value = 0.7;

  const vocalPresence = audioCtx.createBiquadFilter();
  vocalPresence.type = 'peaking';
  vocalPresence.frequency.value = 1800;
  vocalPresence.Q.value = 0.9;
  vocalPresence.gain.value = 5.0;

  const lowPass = audioCtx.createBiquadFilter();
  lowPass.type = 'lowpass';
  lowPass.frequency.value = 7200;
  lowPass.Q.value = 0.7;

  sourceNode.connect(highPass);
  highPass.connect(vocalPresence);
  vocalPresence.connect(lowPass);
  lowPass.connect(workletNode);

  return [highPass, vocalPresence, lowPass];
}

/**
 * Encodes 16 kHz mono signed 16-bit PCM samples into a complete base64 WAV file (audio/wav).
 * Works identically in browser windows, Web Workers, and Chrome MV3 offscreen documents.
 */
export function encodeInt16ToWavBase64(samples: Int16Array, sampleRate = 16000): string {
  const dataByteLength = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // Byte rate
  view.setUint16(32, 2, true); // Block align
  view.setUint16(34, 16, true); // Bits per sample
  writeAscii(36, 'data');
  view.setUint32(40, dataByteLength, true);

  const outBytes = new Uint8Array(buffer);
  const pcmBytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  outBytes.set(pcmBytes, 44);

  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < outBytes.length; i += chunkSize) {
    binary += String.fromCharCode(...outBytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function computeInt16Rms(samples: Int16Array): number {
  if (samples.length === 0) return 0;
  let sumSq = 0;
  const stride = Math.max(1, Math.floor(samples.length / 2000));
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
export class RollingPcmWindowBuffer {
  private readonly sampleRate: number;
  private readonly stepSamples: number;
  private readonly overlapSamples: number;
  private readonly minRmsThreshold: number;

  private chunks: Int16Array[] = [];
  private totalSamples = 0;
  private tailOverlap = new Int16Array(0);
  private currentWindowStartVideoMs = 0;
  private lastKnownVideoMs = 0;
  private lastClockSyncPerfMs = 0;
  private paused = false;

  constructor(options?: {
    sampleRate?: number;
    stepSec?: number;
    overlapSec?: number;
    minRmsThreshold?: number;
    initialVideoMs?: number;
  }) {
    this.sampleRate = options?.sampleRate ?? 16000;
    this.stepSamples = Math.round((options?.stepSec ?? 4.5) * this.sampleRate);
    this.overlapSamples = Math.round((options?.overlapSec ?? 1.0) * this.sampleRate);
    this.minRmsThreshold = options?.minRmsThreshold ?? 0.004;
    this.lastKnownVideoMs = Math.max(0, options?.initialVideoMs ?? 0);
    this.currentWindowStartVideoMs = this.lastKnownVideoMs;
    this.lastClockSyncPerfMs = performance.now();
  }

  private getEstimatedVideoMs(): number {
    if (this.paused) return this.lastKnownVideoMs;
    const elapsed = Math.max(0, performance.now() - this.lastClockSyncPerfMs);
    return Math.max(0, this.lastKnownVideoMs + elapsed);
  }

  syncClock(videoTimeMs: number, paused: boolean): void {
    const safeMs = Math.max(0, videoTimeMs);
    const estimated = this.getEstimatedVideoMs();
    const jumped = Math.abs(safeMs - estimated) > 2500;

    this.lastKnownVideoMs = safeMs;
    this.lastClockSyncPerfMs = performance.now();
    this.paused = paused;

    if (jumped) {
      // User seeked the video — drop stale audio buffer and anchor cleanly to new position
      this.chunks = [];
      this.totalSamples = 0;
      this.tailOverlap = new Int16Array(0);
      this.currentWindowStartVideoMs = safeMs;
    } else if (this.totalSamples === 0) {
      this.currentWindowStartVideoMs = safeMs;
    }
  }

  reset(videoTimeMs = 0): void {
    this.chunks = [];
    this.totalSamples = 0;
    this.tailOverlap = new Int16Array(0);
    this.lastKnownVideoMs = Math.max(0, videoTimeMs);
    this.currentWindowStartVideoMs = this.lastKnownVideoMs;
    this.lastClockSyncPerfMs = performance.now();
    this.paused = false;
  }

  /**
   * Pushes a 16-bit PCM ArrayBuffer frame. Returns an EmittedAudioWindow once stepSamples
   * have accumulated (and audio is above the silence floor), or null otherwise.
   */
  pushPcm(buffer: ArrayBuffer): EmittedAudioWindow | null {
    if (this.paused) return null;

    const incoming = new Int16Array(buffer.slice(0));
    if (incoming.length === 0) return null;

    if (this.totalSamples === 0) {
      const overlapMs = (this.tailOverlap.length / this.sampleRate) * 1000;
      this.currentWindowStartVideoMs = Math.max(0, this.getEstimatedVideoMs() - overlapMs);
    }

    this.chunks.push(incoming);
    this.totalSamples += incoming.length;

    if (this.totalSamples < this.stepSamples) {
      return null;
    }

    // Concatenate tailOverlap + accumulated step chunks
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

    // Preserve last overlapSec for the next rolling window so boundary lyrics are never clipped
    const keepCount = Math.min(this.overlapSamples, combined.length);
    this.tailOverlap = combined.slice(combined.length - keepCount);
    this.chunks = [];
    this.totalSamples = 0;

    const rms = computeInt16Rms(combined);
    const windowStartVideoMs = Math.round(this.currentWindowStartVideoMs);
    const durationSec = Number((combined.length / this.sampleRate).toFixed(2));

    if (rms < this.minRmsThreshold) {
      return null;
    }

    return {
      wavBase64: encodeInt16ToWavBase64(combined, this.sampleRate),
      windowStartVideoMs,
      durationSec,
      rms,
    };
  }
}

function normalizeForDedupe(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .trim();
}

/**
 * Filters out lines that duplicate or are tiny trailing overlaps of recently captured lines.
 */
export function isDuplicateLiveLine(candidateOriginal: string, recentOriginals: string[]): boolean {
  const norm = normalizeForDedupe(candidateOriginal);
  if (!norm || norm.length < 2) return true;

  for (const prev of recentOriginals.slice(-5)) {
    const prevNorm = normalizeForDedupe(prev);
    if (!prevNorm) continue;
    if (norm === prevNorm) return true;
    // If the candidate is a strict substring of the immediately previous line (boundary echo)
    if (prevNorm.includes(norm) && norm.length <= prevNorm.length) return true;
  }
  return false;
}
