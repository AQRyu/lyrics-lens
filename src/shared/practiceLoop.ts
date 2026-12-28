/**
 * Pure practice-mode helpers for single-line / A-B section looping
 * and playback speed stepping across Extension and Web Studio.
 */

export const PRACTICE_SPEED_PRESETS = [0.5, 0.75, 0.85, 1, 1.25] as const;

export interface PracticeLoopRange {
  startIndex: number;
  endIndex: number;
}

export interface PracticeLoopBounds {
  startIndex: number;
  endIndex: number;
  /** Player timeline start timestamp in ms (offset-adjusted) */
  startMs: number;
  /** Player timeline end timestamp in ms (offset-adjusted) */
  endMs: number;
}

/**
 * Computes offset-adjusted player start/end timestamps for a looped line or A-B range.
 */
export function computeLoopBounds(
  lines: ReadonlyArray<{ startTimeMs: number }>,
  range: PracticeLoopRange | null,
  offsetMs: number,
  fallbackLastLineDurationMs = 5500
): PracticeLoopBounds | null {
  if (!range || lines.length === 0) return null;

  const maxIdx = lines.length - 1;
  const rawA = Math.max(0, Math.min(maxIdx, Math.floor(range.startIndex)));
  const rawB = Math.max(0, Math.min(maxIdx, Math.floor(range.endIndex)));
  const startIndex = Math.min(rawA, rawB);
  const endIndex = Math.max(rawA, rawB);

  const startLineMs = Math.max(0, lines[startIndex].startTimeMs);
  const endLineMs = Math.max(startLineMs, lines[endIndex].startTimeMs);

  let rawEndMs: number;
  const nextLine = lines[endIndex + 1];
  if (nextLine && nextLine.startTimeMs > endLineMs) {
    // Rewind 80ms before the next line enters so the loop stays crisp without bleeding into the next phrase
    rawEndMs = Math.max(endLineMs + 350, nextLine.startTimeMs - 80);
  } else {
    rawEndMs = endLineMs + Math.max(1000, fallbackLastLineDurationMs);
  }

  const startMs = Math.max(0, Math.round(startLineMs - offsetMs));
  const endMs = Math.max(startMs + 400, Math.round(rawEndMs - offsetMs));

  return {
    startIndex,
    endIndex,
    startMs,
    endMs,
  };
}

/**
 * Decides whether playback has crossed the loop end boundary and should seek back to startMs,
 * respecting a short seek cooldown so video/iframe seeks never double-trigger.
 */
export function shouldTriggerLoopRewind(params: {
  currentTimeMs: number;
  bounds: PracticeLoopBounds | null;
  nowMs: number;
  lastSeekAtMs: number;
  cooldownMs?: number;
}): boolean {
  const { currentTimeMs, bounds, nowMs, lastSeekAtMs, cooldownMs = 340 } = params;
  if (!bounds) return false;
  if (nowMs - lastSeekAtMs < cooldownMs) return false;
  return currentTimeMs >= bounds.endMs;
}

/**
 * Steps playback speed smoothly to the next slower or faster preset.
 */
export function stepPlaybackSpeed(
  currentRate: number,
  direction: 'slower' | 'faster'
): number {
  const safeRate = Number.isFinite(currentRate) && currentRate > 0 ? currentRate : 1;
  const eps = 0.02;

  if (direction === 'slower') {
    for (let i = PRACTICE_SPEED_PRESETS.length - 1; i >= 0; i--) {
      if (PRACTICE_SPEED_PRESETS[i] < safeRate - eps) {
        return PRACTICE_SPEED_PRESETS[i];
      }
    }
    return PRACTICE_SPEED_PRESETS[0];
  }

  for (let i = 0; i < PRACTICE_SPEED_PRESETS.length; i++) {
    if (PRACTICE_SPEED_PRESETS[i] > safeRate + eps) {
      return PRACTICE_SPEED_PRESETS[i];
    }
  }
  return PRACTICE_SPEED_PRESETS[PRACTICE_SPEED_PRESETS.length - 1];
}

export function formatPlaybackRate(rate: number): string {
  const safe = Number.isFinite(rate) && rate > 0 ? rate : 1;
  const rounded = Math.round(safe * 100) / 100;
  return `${rounded}x`;
}
