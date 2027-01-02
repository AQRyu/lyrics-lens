export interface SyncAnchorPoint {
  lineIndex: number;
  /** The line's stored startTimeMs BEFORE applying any offsetMs. */
  lineStartMs: number;
  /** The player's actual playback clock (ms) when the user clicked "Sync here". */
  actualTimeMs: number;
}

export interface DriftWarpResult<T extends { startTimeMs: number }> {
  appliedWarp: boolean;
  /** Tempo scale applied to LRC timestamps (1.0 = identical speed, >1 = LRC stretched slower, <1 = compressed faster). */
  scale: number;
  /** Signed percentage speed adjustment, e.g. +2.4 means +2.4% longer duration. */
  driftPct: number;
  /** If appliedWarp is true, these are the calibrated lines (with offset baked in). */
  updatedLines?: T[];
  /** Constant offsetMs to apply (0 when appliedWarp is true; computed shift otherwise). */
  nextOffsetMs: number;
  /** Why warp was skipped if appliedWarp is false. */
  fallbackReason?: 'too-close' | 'out-of-range' | 'negligible-drift';
}

export interface TimingMismatchDiagnosis {
  hasMismatch: boolean;
  kind: 'mv-intro' | 'shorter-cut' | 'truncated-lrc' | 'none';
  deltaSec: number;
  message: string;
}

export interface LrcTimestampQuality {
  lineCount: number;
  uniqueTimestampRatio: number;
  spanSec: number;
  lastLineSec: number;
  isTruncatedForVideo: boolean;
  hasBrokenTimestamps: boolean;
  qualityScoreDelta: number;
}

const LRC_OFFSET_TAG_REGEX = /\[offset\s*:\s*([+-]?\d+)\s*\]/i;
const ENHANCED_WORD_TAG_REGEX = /<\d{1,3}:\d{2}(?:\.\d{1,3})?>/g;
const LINE_TIMESTAMP_REGEX = /\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]/g;

/**
 * Extracts standard LRC `[offset:+/-ms]` metadata tag.
 * Per the LRC specification, positive offset shifts timestamps earlier (-offset ms)
 * and negative offset shifts timestamps later (+|offset| ms).
 */
export function extractLrcHeaderOffsetMs(lrcText: string): number {
  const match = lrcText.match(LRC_OFFSET_TAG_REGEX);
  if (!match) return 0;
  const parsed = parseInt(match[1], 10);
  if (!Number.isFinite(parsed)) return 0;
  return Math.max(-60_000, Math.min(60_000, parsed));
}

/**
 * Removes inline Enhanced LRC word/syllable timestamp tags such as `<00:12.34>`
 * while keeping clean readable lyric spacing.
 */
export function stripEnhancedLrcTags(text: string): string {
  return text.replace(ENHANCED_WORD_TAG_REGEX, '').replace(/\s{2,}/g, ' ').trim();
}

/**
 * Parses an ISO-8601 duration string (e.g. YouTube's meta[itemprop="duration"] "PT3M42S")
 * into whole seconds.
 */
export function parseIso8601DurationSec(iso: string | null | undefined): number | undefined {
  if (!iso) return undefined;
  const match = iso.trim().match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  if (!match) return undefined;
  const hours = match[1] ? parseInt(match[1], 10) : 0;
  const mins = match[2] ? parseInt(match[2], 10) : 0;
  const secs = match[3] ? parseInt(match[3], 10) : 0;
  const total = hours * 3600 + mins * 60 + secs;
  return total > 5 ? total : undefined;
}

/**
 * Computes a safe 2-point linear drift warp from two user "Sync here" anchor clicks.
 * - Anchor A (first click) and Anchor B (second click) must be separated by >= 15s in lyric time
 *   and >= 10s in real playback time.
 * - Speed scale is clamped to [0.75, 1.35] so accidental clicks on wrong lines never corrupt timestamps.
 * - If drift is smaller than 0.4%, treats it as a clean constant offset adjustment instead of warping.
 */
export function computeTwoPointDriftWarp<T extends { startTimeMs: number }>(
  lines: T[],
  anchorA: SyncAnchorPoint,
  anchorB: SyncAnchorPoint
): DriftWarpResult<T> {
  const simpleOffsetMs = Math.round(anchorB.lineStartMs - anchorB.actualTimeMs);
  const deltaLineMs = anchorB.lineStartMs - anchorA.lineStartMs;
  const deltaActualMs = anchorB.actualTimeMs - anchorA.actualTimeMs;

  if (Math.abs(deltaLineMs) < 15_000 || Math.abs(deltaActualMs) < 10_000) {
    return {
      appliedWarp: false,
      scale: 1,
      driftPct: 0,
      nextOffsetMs: simpleOffsetMs,
      fallbackReason: 'too-close',
    };
  }

  // Anchors must move in the same chronological direction
  if (Math.sign(deltaLineMs) !== Math.sign(deltaActualMs)) {
    return {
      appliedWarp: false,
      scale: 1,
      driftPct: 0,
      nextOffsetMs: simpleOffsetMs,
      fallbackReason: 'out-of-range',
    };
  }

  const scale = deltaActualMs / deltaLineMs;
  if (!Number.isFinite(scale) || scale < 0.75 || scale > 1.35) {
    return {
      appliedWarp: false,
      scale: 1,
      driftPct: 0,
      nextOffsetMs: simpleOffsetMs,
      fallbackReason: 'out-of-range',
    };
  }

  const driftPct = Math.round((scale - 1) * 1000) / 10;
  if (Math.abs(scale - 1) < 0.004) {
    return {
      appliedWarp: false,
      scale: 1,
      driftPct: 0,
      nextOffsetMs: simpleOffsetMs,
      fallbackReason: 'negligible-drift',
    };
  }

  let prevMs = -1;
  const updatedLines = lines.map((line) => {
    const rawWarped = Math.round(anchorA.actualTimeMs + (line.startTimeMs - anchorA.lineStartMs) * scale);
    const clamped = Math.max(prevMs + 1, Math.max(0, rawWarped));
    prevMs = clamped;
    return {
      ...line,
      startTimeMs: clamped,
    };
  });

  return {
    appliedWarp: true,
    scale,
    driftPct,
    updatedLines,
    nextOffsetMs: 0,
  };
}

/**
 * Evaluates whether a synced LRC's timestamps are healthy and cover the expected video duration.
 * Used during multi-provider candidate ranking to demote truncated previews or broken timestamps.
 */
export function analyzeLrcTimestampQuality(
  rawLrc: string | null | undefined,
  expectedDurationSec?: number
): LrcTimestampQuality {
  if (!rawLrc || !rawLrc.trim()) {
    return {
      lineCount: 0,
      uniqueTimestampRatio: 0,
      spanSec: 0,
      lastLineSec: 0,
      isTruncatedForVideo: false,
      hasBrokenTimestamps: false,
      qualityScoreDelta: 0,
    };
  }

  const timestamps: number[] = [];
  for (const rawLine of rawLrc.split(/\r?\n/)) {
    LINE_TIMESTAMP_REGEX.lastIndex = 0;
    const lineStamps: number[] = [];
    let m: RegExpExecArray | null;
    while ((m = LINE_TIMESTAMP_REGEX.exec(rawLine)) !== null) {
      const mins = parseInt(m[1], 10);
      const secs = parseInt(m[2], 10);
      const frac = m[3] ?? '0';
      const ms =
        frac.length === 1
          ? parseInt(frac, 10) * 100
          : frac.length === 2
            ? parseInt(frac, 10) * 10
            : parseInt(frac.slice(0, 3), 10);
      lineStamps.push((mins * 60 + secs) * 1000 + ms);
    }
    if (lineStamps.length === 0) continue;
    const text = stripEnhancedLrcTags(rawLine.replace(LINE_TIMESTAMP_REGEX, ''));
    if (!text) continue;
    timestamps.push(...lineStamps);
  }

  if (timestamps.length === 0) {
    return {
      lineCount: 0,
      uniqueTimestampRatio: 0,
      spanSec: 0,
      lastLineSec: 0,
      isTruncatedForVideo: false,
      hasBrokenTimestamps: true,
      qualityScoreDelta: -45,
    };
  }

  timestamps.sort((a, b) => a - b);
  const uniqueCount = new Set(timestamps).size;
  const uniqueTimestampRatio = uniqueCount / timestamps.length;
  const firstSec = timestamps[0] / 1000;
  const lastLineSec = timestamps[timestamps.length - 1] / 1000;
  const spanSec = Math.max(0, lastLineSec - firstSec);

  const hasBrokenTimestamps =
    timestamps.length >= 6 && (uniqueTimestampRatio < 0.6 || spanSec < 20);
  const isTruncatedForVideo = Boolean(
    expectedDurationSec &&
      expectedDurationSec >= 90 &&
      lastLineSec > 0 &&
      lastLineSec < expectedDurationSec * 0.45 &&
      expectedDurationSec - lastLineSec >= 45
  );

  let qualityScoreDelta = 0;
  if (hasBrokenTimestamps) qualityScoreDelta -= 55;
  if (isTruncatedForVideo) qualityScoreDelta -= 50;
  if (!hasBrokenTimestamps && !isTruncatedForVideo && timestamps.length >= 12 && uniqueTimestampRatio >= 0.9) {
    qualityScoreDelta += 14;
  }

  return {
    lineCount: timestamps.length,
    uniqueTimestampRatio,
    spanSec,
    lastLineSec,
    isTruncatedForVideo,
    hasBrokenTimestamps,
    qualityScoreDelta,
  };
}

/**
 * Checks whether the matched lyrics duration or timestamp span noticeably disagrees with the active video,
 * returning a calm, actionable nudge only when the discrepancy is likely to cause sync drift.
 */
export function analyzeTimingMismatch(params: {
  videoDurationSec?: number;
  trackDurationSec?: number;
  lines: Array<{ startTimeMs: number }>;
  isTimingEstimated?: boolean;
  offsetMs?: number;
}): TimingMismatchDiagnosis {
  const { videoDurationSec, trackDurationSec, lines, isTimingEstimated, offsetMs = 0 } = params;
  if (isTimingEstimated || !videoDurationSec || videoDurationSec < 30 || lines.length < 3) {
    return { hasMismatch: false, kind: 'none', deltaSec: 0, message: '' };
  }

  const lastLineSec = Math.round((lines[lines.length - 1]?.startTimeMs ?? 0) / 1000);
  if (
    videoDurationSec >= 90 &&
    lastLineSec > 0 &&
    lastLineSec < videoDurationSec * 0.5 &&
    videoDurationSec - lastLineSec >= 45
  ) {
    const delta = Math.round(videoDurationSec - lastLineSec);
    return {
      hasMismatch: true,
      kind: 'truncated-lrc',
      deltaSec: delta,
      message: `Lyrics end early (${Math.floor(lastLineSec / 60)}:${String(lastLineSec % 60).padStart(2, '0')} vs video) · Try another match or adjust Sync.`,
    };
  }

  if (!trackDurationSec || trackDurationSec < 20) {
    return { hasMismatch: false, kind: 'none', deltaSec: 0, message: '' };
  }

  // If the user already applied a substantial sync offset, they've already compensated for an MV intro/cut
  if (Math.abs(offsetMs) >= 2000) {
    return { hasMismatch: false, kind: 'none', deltaSec: 0, message: '' };
  }

  const signedDeltaSec = Math.round(videoDurationSec - trackDurationSec);
  if (Math.abs(signedDeltaSec) < 8) {
    return { hasMismatch: false, kind: 'none', deltaSec: signedDeltaSec, message: '' };
  }

  if (signedDeltaSec > 0) {
    return {
      hasMismatch: true,
      kind: 'mv-intro',
      deltaSec: signedDeltaSec,
      message: `Video is ${signedDeltaSec}s longer than matched lyrics (possible MV intro) · Click Sync here on line 1 or switch match.`,
    };
  }

  const shorterBy = Math.abs(signedDeltaSec);
  return {
    hasMismatch: true,
    kind: 'shorter-cut',
    deltaSec: signedDeltaSec,
    message: `Matched lyrics are ${shorterBy}s longer than this video · Try another match or Sync here if it drifts.`,
  };
}
