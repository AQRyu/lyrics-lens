export interface SpringScrollState {
  position: number;
  velocity: number;
}

export interface SpringStepResult extends SpringScrollState {
  settled: boolean;
}

/**
 * Analytic critically-damped spring step for smooth lyric scrolling.
 * - Unconditionally stable at any frame rate (15Hz–240Hz)
 * - Starts from velocity 0 with gentle ease-in (no abrupt frame-1 jump)
 * - Zero overshoot when retargeted from rest
 * - Preserves momentum seamlessly when target changes mid-glide
 */
export function stepCriticallyDampedSpring(params: {
  position: number;
  velocity: number;
  target: number;
  dtSec: number;
  omega: number;
  minPos?: number;
  maxPos?: number;
}): SpringStepResult {
  const { target, omega } = params;
  const minPos = params.minPos ?? 0;
  const maxPos = Math.max(minPos, params.maxPos ?? Number.POSITIVE_INFINITY);
  const clampedTarget = Math.max(minPos, Math.min(maxPos, target));
  const dt = Math.min(0.05, Math.max(0.001, params.dtSec));

  const x0 = params.position - clampedTarget;
  const v0 = params.velocity;
  const exp = Math.exp(-omega * dt);

  const nextX = (x0 + (v0 + omega * x0) * dt) * exp;
  const nextV = (v0 - omega * (v0 + omega * x0) * dt) * exp;

  const rawPos = clampedTarget + nextX;
  const nextPos = Math.max(minPos, Math.min(maxPos, rawPos));

  if (Math.abs(nextPos - clampedTarget) < 0.25 && Math.abs(nextV) < 1.5) {
    return {
      position: clampedTarget,
      velocity: 0,
      settled: true,
    };
  }

  return {
    position: nextPos,
    velocity: nextPos === rawPos ? nextV : 0,
    settled: false,
  };
}

/**
 * Chooses spring stiffness (rad/s) for natural lyric gliding:
 * - Calmer (~550–650ms settle) for adjacent line advances so the slide is clearly visible
 * - Faster (~380–450ms settle) for long seeks across the song
 */
export function chooseLyricScrollOmega(distancePx: number): number {
  const absDist = Math.abs(distancePx);
  if (absDist > 420) return 10.5;
  if (absDist > 220) return 8.8;
  return 7.4;
}
