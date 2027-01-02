import { describe, expect, it } from 'vitest';
import {
  analyzeLrcTimestampQuality,
  analyzeTimingMismatch,
  computeTwoPointDriftWarp,
  extractLrcHeaderOffsetMs,
  parseIso8601DurationSec,
  stripEnhancedLrcTags,
} from '../timingSync.ts';
import { parseLrc } from '../lrcParser.ts';
import { rankLrclibCandidates } from '../lrcMatcher.ts';
import type { LrclibTrack } from '../types.ts';

describe('timingSync', () => {
  it('parses LRC [offset:+/-ms] header tags and strips Enhanced LRC word tags', () => {
    expect(extractLrcHeaderOffsetMs('[offset:1500]\n[00:10.00]Hello')).toBe(1500);
    expect(extractLrcHeaderOffsetMs('[offset:-800]\n[00:10.00]Hello')).toBe(-800);
    expect(stripEnhancedLrcTags('<00:10.00>Hello <00:10.50>world')).toBe('Hello world');

    const parsed = parseLrc('[offset:1500]\n[00:10.00]<00:10.00>Hello <00:10.50>world\n[00:20.00]Line two');
    expect(parsed).toEqual([
      { startTimeMs: 8500, original: 'Hello world' },
      { startTimeMs: 18500, original: 'Line two' },
    ]);
  });

  it('computes 2-point linear drift warp when lyrics gradually drift out of sync', () => {
    const lines = [
      { id: '1', startTimeMs: 10_000, original: 'L1' },
      { id: '2', startTimeMs: 60_000, original: 'L2' },
      { id: '3', startTimeMs: 110_000, original: 'L3' },
    ];
    // Video has a +5s intro AND runs 5% slower (100s of LRC takes 105s of real playback)
    const result = computeTwoPointDriftWarp(
      lines,
      { lineIndex: 0, lineStartMs: 10_000, actualTimeMs: 15_000 },
      { lineIndex: 2, lineStartMs: 110_000, actualTimeMs: 120_000 }
    );

    expect(result.appliedWarp).toBe(true);
    expect(result.scale).toBeCloseTo(1.05, 3);
    expect(result.driftPct).toBeCloseTo(5.0, 1);
    expect(result.nextOffsetMs).toBe(0);
    expect(result.updatedLines?.map((l) => l.startTimeMs)).toEqual([15_000, 67_500, 120_000]);
  });

  it('safely rejects accidental misclicks that produce extreme speed ratios', () => {
    const lines = [
      { id: '1', startTimeMs: 10_000, original: 'L1' },
      { id: '2', startTimeMs: 110_000, original: 'L2' },
    ];
    const result = computeTwoPointDriftWarp(
      lines,
      { lineIndex: 0, lineStartMs: 10_000, actualTimeMs: 10_000 },
      { lineIndex: 1, lineStartMs: 110_000, actualTimeMs: 30_000 }
    );

    expect(result.appliedWarp).toBe(false);
    expect(result.fallbackReason).toBe('out-of-range');
  });

  it('demotes truncated synced preview LRCs below complete synced LRCs during ranking', () => {
    const truncatedPreview: LrclibTrack = {
      id: 1,
      trackName: 'Sunset Road',
      artistName: 'Demo Band',
      duration: 210,
      syncedLyrics: Array.from({ length: 12 }, (_, i) => `[00:${String(i * 3).padStart(2, '0')}.00]Line ${i + 1}`).join('\n'),
      provider: 'kugou',
    };
    const fullSynced: LrclibTrack = {
      id: 2,
      trackName: 'Sunset Road',
      artistName: 'Demo Band',
      duration: 211,
      syncedLyrics: Array.from({ length: 20 }, (_, i) => {
        const sec = 10 + i * 10;
        const mm = String(Math.floor(sec / 60)).padStart(2, '0');
        const ss = String(sec % 60).padStart(2, '0');
        return `[${mm}:${ss}.00]Complete lyric line ${i + 1}`;
      }).join('\n'),
      provider: 'lrclib',
    };

    expect(analyzeLrcTimestampQuality(truncatedPreview.syncedLyrics, 210).isTruncatedForVideo).toBe(true);
    expect(analyzeLrcTimestampQuality(fullSynced.syncedLyrics, 210).isTruncatedForVideo).toBe(false);

    const ranked = rankLrclibCandidates([truncatedPreview, fullSynced], {
      rawTitle: 'Demo Band - Sunset Road',
      expectedTitle: 'Sunset Road',
      durationSec: 210,
      preferNativeScript: false,
    });
    expect(ranked.match?.id).toBe(2);
  });

  it('diagnoses MV intro and shorter-cut duration mismatches and parses ISO-8601 duration', () => {
    expect(parseIso8601DurationSec('PT3M42S')).toBe(222);
    expect(parseIso8601DurationSec('PT1H2M5S')).toBe(3725);

    const lines = [
      { startTimeMs: 10_000 },
      { startTimeMs: 90_000 },
      { startTimeMs: 195_000 },
    ];
    const mvIntro = analyzeTimingMismatch({
      videoDurationSec: 220,
      trackDurationSec: 205,
      lines,
    });
    expect(mvIntro.hasMismatch).toBe(true);
    expect(mvIntro.kind).toBe('mv-intro');

    // Already compensated by user offset -> stays quiet
    const compensated = analyzeTimingMismatch({
      videoDurationSec: 220,
      trackDurationSec: 205,
      lines,
      offsetMs: -15_000,
    });
    expect(compensated.hasMismatch).toBe(false);
  });
});
