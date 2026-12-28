import { describe, expect, it } from 'vitest';
import {
  computeLoopBounds,
  formatPlaybackRate,
  shouldTriggerLoopRewind,
  stepPlaybackSpeed,
} from '../practiceLoop.ts';

describe('practiceLoop', () => {
  const sampleLines = [
    { startTimeMs: 10000 },
    { startTimeMs: 15000 },
    { startTimeMs: 21000 },
    { startTimeMs: 26500 },
  ];

  it('computes single-line loop bounds with 80ms lead-out and offset adjustment', () => {
    const bounds = computeLoopBounds(sampleLines, { startIndex: 1, endIndex: 1 }, 500);
    expect(bounds).toEqual({
      startIndex: 1,
      endIndex: 1,
      startMs: 14500,
      endMs: 20420,
    });
  });

  it('normalizes reversed A-B indices and computes section bounds', () => {
    const bounds = computeLoopBounds(sampleLines, { startIndex: 2, endIndex: 0 }, 0);
    expect(bounds).toEqual({
      startIndex: 0,
      endIndex: 2,
      startMs: 10000,
      endMs: 26420,
    });
  });

  it('handles the last line using fallback duration', () => {
    const bounds = computeLoopBounds(sampleLines, { startIndex: 3, endIndex: 3 }, 0, 5000);
    expect(bounds).toEqual({
      startIndex: 3,
      endIndex: 3,
      startMs: 26500,
      endMs: 31500,
    });
  });

  it('enforces rewind cooldown so seeks do not double-trigger', () => {
    const bounds = computeLoopBounds(sampleLines, { startIndex: 0, endIndex: 0 }, 0)!;
    expect(
      shouldTriggerLoopRewind({
        currentTimeMs: 14950,
        bounds,
        nowMs: 1000,
        lastSeekAtMs: 0,
      })
    ).toBe(true);

    // Within 340ms cooldown
    expect(
      shouldTriggerLoopRewind({
        currentTimeMs: 14980,
        bounds,
        nowMs: 1200,
        lastSeekAtMs: 1000,
      })
    ).toBe(false);

    // Before end boundary
    expect(
      shouldTriggerLoopRewind({
        currentTimeMs: 12000,
        bounds,
        nowMs: 2000,
        lastSeekAtMs: 0,
      })
    ).toBe(false);
  });

  it('steps playback speed smoothly across presets and formats labels cleanly', () => {
    expect(stepPlaybackSpeed(1, 'slower')).toBe(0.85);
    expect(stepPlaybackSpeed(0.85, 'slower')).toBe(0.75);
    expect(stepPlaybackSpeed(0.75, 'slower')).toBe(0.5);
    expect(stepPlaybackSpeed(0.5, 'slower')).toBe(0.5);

    expect(stepPlaybackSpeed(0.5, 'faster')).toBe(0.75);
    expect(stepPlaybackSpeed(0.75, 'faster')).toBe(0.85);
    expect(stepPlaybackSpeed(0.85, 'faster')).toBe(1);
    expect(stepPlaybackSpeed(1, 'faster')).toBe(1.25);
    expect(stepPlaybackSpeed(1.25, 'faster')).toBe(1.25);

    expect(formatPlaybackRate(1)).toBe('1x');
    expect(formatPlaybackRate(0.75)).toBe('0.75x');
    expect(formatPlaybackRate(1.25)).toBe('1.25x');
  });
});
