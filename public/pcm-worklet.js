/**
 * LyricLens AudioWorkletProcessor
 * Downsamples arbitrary host AudioContext audio (e.g. 44.1kHz / 48kHz stereo or mono)
 * into 16 kHz mono 16-bit signed little-endian PCM frames for gemini-3.5-transcribe-live.
 */
class LyricLensPcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.targetSampleRate = 16000;
    this.chunkSamples = 1600; // 100ms chunks at 16 kHz
    this.accumulator = new Int16Array(this.chunkSamples);
    this.writeOffset = 0;
    this.resamplePhase = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) {
      return true;
    }

    const channel0 = input[0];
    const channel1 = input.length > 1 ? input[1] : null;
    if (!channel0 || channel0.length === 0) {
      return true;
    }

    const ratio = sampleRate / this.targetSampleRate;
    const inputLen = channel0.length;

    let pos = this.resamplePhase;
    while (pos < inputLen) {
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const nextIdx = Math.min(idx + 1, inputLen - 1);

      const s0 = channel1 ? (channel0[idx] + channel1[idx]) * 0.5 : channel0[idx];
      const s1 = channel1 ? (channel0[nextIdx] + channel1[nextIdx]) * 0.5 : channel0[nextIdx];
      const interpolated = s0 + (s1 - s0) * frac;

      const clamped = Math.max(-1, Math.min(1, interpolated));
      this.accumulator[this.writeOffset++] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;

      if (this.writeOffset >= this.chunkSamples) {
        const out = new Int16Array(this.accumulator);
        this.port.postMessage(out.buffer, [out.buffer]);
        this.writeOffset = 0;
      }

      pos += ratio;
    }

    this.resamplePhase = pos - inputLen;
    return true;
  }
}

registerProcessor('lyriclens-pcm-processor', LyricLensPcmProcessor);
