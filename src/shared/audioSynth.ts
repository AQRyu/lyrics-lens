import type { SampleTrack } from './types.ts';

function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/**
 * Synthesizes a warm lo-fi electric-piano stereo WAV Blob for a sample track
 * so the HTMLAudioElement has real playable audio, accurate duration, scrubbing,
 * and capturable Web Audio output without relying on external audio hosts.
 */
export function synthesizeSampleTrackWavUrl(track: SampleTrack): string {
  const sampleRate = 22050;
  const numChannels = 2;
  const durationSec = track.durationSec;
  const totalSamples = Math.floor(sampleRate * durationSec);
  const buffer = new ArrayBuffer(44 + totalSamples * numChannels * 2);
  const view = new DataView(buffer);

  // RIFF / WAVE header
  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + totalSamples * numChannels * 2, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * 2, true);
  view.setUint16(32, numChannels * 2, true);
  view.setUint16(34, 16, true);
  writeString(36, 'data');
  view.setUint32(40, totalSamples * numChannels * 2, true);

  const beatSec = 60 / track.bpm;
  const barSec = beatSec * 4;
  const chords = track.chords;

  let offset = 44;
  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    const barIdx = Math.floor(t / barSec) % chords.length;
    const chord = chords[barIdx];
    const barPos = t % barSec;
    const beatPos = t % beatSec;

    // Warm Rhodes-like envelope per bar
    const attack = Math.min(1, barPos / 0.06);
    const decay = Math.exp(-barPos * 0.65);
    const padEnv = attack * (0.35 + 0.65 * decay);

    // Subtle arpeggio bell pluck on each beat
    const noteIdx = Math.floor(barPos / beatSec) % chord.length;
    const arpFreq = midiToFreq(chord[noteIdx] + 12);
    const arpEnv = Math.min(1, beatPos / 0.012) * Math.exp(-beatPos * 3.8);

    // Master fade in/out
    const fadeIn = Math.min(1, t / 0.8);
    const fadeOut = Math.min(1, (durationSec - t) / 1.8);
    const masterEnv = fadeIn * fadeOut;

    let left = 0;
    let right = 0;

    for (let n = 0; n < chord.length; n++) {
      const freq = midiToFreq(chord[n]);
      const fundamental = Math.sin(2 * Math.PI * freq * t);
      const secondHarmonic = 0.22 * Math.sin(2 * Math.PI * freq * 2 * t) * Math.exp(-barPos * 1.4);
      const voice = (fundamental + secondHarmonic) * padEnv * 0.14;

      // Gentle stereo spread
      const pan = n / Math.max(1, chord.length - 1);
      left += voice * (1 - pan * 0.35);
      right += voice * (0.65 + pan * 0.35);
    }

    // Subtle warm bass root
    const bassFreq = midiToFreq(chord[0] - 12);
    const bass = Math.sin(2 * Math.PI * bassFreq * t) * padEnv * 0.16;
    left += bass;
    right += bass;

    // Soft stereo Rhodes top melody pluck
    const arp = (Math.sin(2 * Math.PI * arpFreq * t) + 0.18 * Math.sin(2 * Math.PI * arpFreq * 3 * t)) * arpEnv * 0.11;
    const stereoWave = 0.5 + 0.25 * Math.sin(2 * Math.PI * 0.25 * t);
    left += arp * stereoWave;
    right += arp * (1 - stereoWave);

    // Soft analog tape warmth clamp
    const lSample = Math.max(-1, Math.min(1, Math.tanh(left * masterEnv * 1.15)));
    const rSample = Math.max(-1, Math.min(1, Math.tanh(right * masterEnv * 1.15)));

    view.setInt16(offset, Math.round(lSample * 32767), true);
    offset += 2;
    view.setInt16(offset, Math.round(rSample * 32767), true);
    offset += 2;
  }

  const blob = new Blob([buffer], { type: 'audio/wav' });
  return URL.createObjectURL(blob);
}
