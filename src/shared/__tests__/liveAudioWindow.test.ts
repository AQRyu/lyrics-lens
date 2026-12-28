import { describe, expect, it } from 'vitest';
import {
  RollingPcmWindowBuffer,
  computeInt16Rms,
  encodeInt16ToWavBase64,
  isDuplicateLiveLine,
} from '../liveAudioWindow.ts';

describe('liveAudioWindow', () => {
  it('encodes valid RIFF/WAVE headers for 16 kHz mono PCM', () => {
    const samples = new Int16Array([0, 4000, -4000, 8000]);
    const b64 = encodeInt16ToWavBase64(samples, 16000);
    const bytes = Buffer.from(b64, 'base64');
    expect(bytes.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(bytes.subarray(8, 12).toString('ascii')).toBe('WAVE');
    expect(bytes.length).toBe(44 + samples.length * 2);
  });

  it('gates silence and emits overlapping windows when audio exceeds RMS floor', () => {
    const buf = new RollingPcmWindowBuffer({
      sampleRate: 1000,
      stepSec: 0.5,
      overlapSec: 0.1,
      minRmsThreshold: 0.01,
      initialVideoMs: 1000,
    });

    const silent = new Int16Array(500);
    expect(computeInt16Rms(silent)).toBe(0);
    expect(buf.pushPcm(silent.buffer)).toBeNull();

    const loud = new Int16Array(500).fill(6000);
    const emitted = buf.pushPcm(loud.buffer);
    expect(emitted).not.toBeNull();
    expect(emitted!.rms).toBeGreaterThan(0.1);
    expect(emitted!.wavBase64.length).toBeGreaterThan(60);
  });

  it('deduplicates repeated and trailing boundary echo lines', () => {
    const recent = ['今夜月色真美', '我多么想见你'];
    expect(isDuplicateLiveLine('我多么想见你', recent)).toBe(true);
    expect(isDuplicateLiveLine('想见你', recent)).toBe(true);
    expect(isDuplicateLiveLine('明天也会在一起', recent)).toBe(false);
  });
});
