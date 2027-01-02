import { describe, expect, it } from 'vitest';
import { chooseLyricScrollOmega, stepCriticallyDampedSpring } from '../smoothScroll.ts';

describe('smoothScroll critically-damped spring', () => {
  it('slides monotonically toward target with gentle ease-in and zero overshoot', () => {
    let pos = 100;
    let vel = 0;
    const target = 184; // typical 84px 3-layer lyric row
    const omega = chooseLyricScrollOmega(target - pos);

    const positions: number[] = [pos];
    let settled = false;

    for (let frame = 0; frame < 120; frame++) {
      const next = stepCriticallyDampedSpring({
        position: pos,
        velocity: vel,
        target,
        dtSec: 1 / 60,
        omega,
        minPos: 0,
        maxPos: 2000,
      });
      // Never moves backwards or overshoots target
      expect(next.position).toBeGreaterThanOrEqual(pos);
      expect(next.position).toBeLessThanOrEqual(target);
      pos = next.position;
      vel = next.velocity;
      positions.push(pos);
      if (next.settled) {
        settled = true;
        break;
      }
    }

    // Frame 1 should ease in gently (< 5% of total jump), not leap forward abruptly
    expect(positions[1] - positions[0]).toBeLessThan(4);
    expect(settled).toBe(true);
    expect(pos).toBe(target);
  });

  it('preserves momentum cleanly when a new lyric line activates mid-glide', () => {
    let pos = 0;
    let vel = 0;
    // Glide halfway toward line 1 (84px)
    for (let i = 0; i < 12; i++) {
      const next = stepCriticallyDampedSpring({
        position: pos,
        velocity: vel,
        target: 84,
        dtSec: 1 / 60,
        omega: 7.4,
        minPos: 0,
        maxPos: 2000,
      });
      pos = next.position;
      vel = next.velocity;
    }

    expect(vel).toBeGreaterThan(50);
    const posBeforeRetarget = pos;

    // Retarget to line 2 (168px) while still moving
    const afterRetarget = stepCriticallyDampedSpring({
      position: pos,
      velocity: vel,
      target: 168,
      dtSec: 1 / 60,
      omega: 7.4,
      minPos: 0,
      maxPos: 2000,
    });
    expect(afterRetarget.position).toBeGreaterThan(posBeforeRetarget);
    expect(afterRetarget.velocity).toBeGreaterThan(vel * 0.8);
  });
});
