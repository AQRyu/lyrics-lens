import type { AnnotatedLine, AnnotatedTrack, LrcLine } from './types.ts';
import { extractLrcHeaderOffsetMs, stripEnhancedLrcTags } from './timingSync.ts';

const TIMESTAMP_REGEX = /\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]/g;

/**
 * Parses standard and Enhanced timestamped .lrc text into sorted millisecond-indexed lyric lines.
 * Supports multi-timestamp lines (`[00:12.00][01:20.50]Chorus`), header `[offset:+/-ms]` tags,
 * and strips inline word-level Enhanced LRC `<00:12.34>` tags cleanly.
 */
export function parseLrc(lrcText: string): LrcLine[] {
  const results: LrcLine[] = [];
  const headerOffsetMs = extractLrcHeaderOffsetMs(lrcText);
  const rawLines = lrcText.split(/\r?\n/);

  for (const rawLine of rawLines) {
    const timestamps: number[] = [];
    let match: RegExpExecArray | null;
    TIMESTAMP_REGEX.lastIndex = 0;

    while ((match = TIMESTAMP_REGEX.exec(rawLine)) !== null) {
      const minutes = parseInt(match[1], 10);
      const seconds = parseInt(match[2], 10);
      const fracStr = match[3] ?? '0';
      const millis =
        fracStr.length === 1
          ? parseInt(fracStr, 10) * 100
          : fracStr.length === 2
            ? parseInt(fracStr, 10) * 10
            : parseInt(fracStr.slice(0, 3), 10);
      const rawMs = (minutes * 60 + seconds) * 1000 + millis;
      // Standard LRC [offset:+N] shifts lyrics N ms earlier; [offset:-N] shifts them later
      timestamps.push(Math.max(0, rawMs - headerOffsetMs));
    }

    if (timestamps.length === 0) continue;

    const text = stripEnhancedLrcTags(rawLine.replace(TIMESTAMP_REGEX, ''));
    if (!text) continue;

    for (const startTimeMs of timestamps) {
      results.push({ startTimeMs, original: text });
    }
  }

  return results.sort((a, b) => a.startTimeMs - b.startTimeMs);
}

/**
 * Formats milliseconds into tabular MM:SS.cc display format.
 */
export function formatTimestamp(ms: number, includeCentiseconds = false): string {
  const safeMs = Math.max(0, Math.round(ms));
  const totalSeconds = Math.floor(safeMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const centiseconds = Math.floor((safeMs % 1000) / 10);

  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  if (!includeCentiseconds) return `${mm}:${ss}`;
  const cc = String(centiseconds).padStart(2, '0');
  return `${mm}:${ss}.${cc}`;
}

/**
 * Binary search for the active lyric line given playback time + manual offset.
 */
export function findActiveLineIndex(
  lines: Array<{ startTimeMs: number }>,
  currentTimeMs: number,
  offsetMs = 0
): number {
  if (lines.length === 0) return -1;
  const adjusted = currentTimeMs + offsetMs;
  if (adjusted < lines[0].startTimeMs) return -1;

  let low = 0;
  let high = lines.length - 1;
  let result = 0;

  while (low <= high) {
    const mid = (low + high) >> 1;
    if (lines[mid].startTimeMs <= adjusted) {
      result = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return result;
}

/**
 * Cleans noisy YouTube / music video titles into artist + track pairs for LRCLIB lookups.
 * Example: "Jay Chou - 告白氣球 (Love Confession) [Official MV] 4K" -> { artist: "Jay Chou", title: "告白氣球" }
 */
export function cleanVideoTitle(rawTitle: string): { artist: string; title: string; query: string } {
  const withoutTrailing = rawTitle
    .replace(/\s*-\s*YouTube$/i, '')
    .replace(
      /\s*[\[\(【（][^\]\)】）]*(official|mv|music\s*video|lyric|lyrics|audio|hd|4k|live|ver\.?|version|sub|eng|cc|feat\.?|ft\.?|ost)[^\]\)】）]*[\]\)】）]/gi,
      ''
    )
    .trim();

  const pipeSegments = withoutTrailing
    .split(/\s*(?:\|\||\|+|｜)\s*/)
    .map((s) => s.trim())
    .filter(
      (s) =>
        s.length > 0 &&
        !/^(vietsub|engsub|pinyin|romaji|sub\s*viet|vietsub\s*\+\s*pinyin|lyrics?|official|mv|ost|full|hd|4k|tiktok|douyin)$/i.test(
          s
        )
    );

  // Prefer a segment containing native CJK/Kana/Hangul or an "Artist - Title" separator
  const chosenSegment =
    pipeSegments.find((s) => /[\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]/.test(s)) ||
    pipeSegments.find((s) => /\s[-–—]\s/.test(s)) ||
    pipeSegments[0] ||
    withoutTrailing;

  const cleaned = chosenSegment.replace(/\s{2,}/g, ' ').trim();

  const separators = [' - ', ' – ', ' — ', ' : ', ' 「', ' 《'];
  for (const sep of separators) {
    const idx = cleaned.indexOf(sep);
    if (idx > 0) {
      const left = cleaned.slice(0, idx).trim();
      const right = cleaned
        .slice(idx + sep.length)
        .replace(/[」》]+$/, '')
        .trim();
      if (left && right) {
        // Common Vietnamese / Asian YouTube cover pattern: "Viên Đá Nhỏ - Tịch Dương Cover"
        if (/\bcover\b/i.test(right) && !/\bcover\b/i.test(left)) {
          const cleanArtist = right.replace(/\s*\b(?:cover|by)\b\s*/gi, ' ').replace(/\s{2,}/g, ' ').trim();
          return {
            artist: cleanArtist,
            title: left,
            query: cleanArtist ? `${cleanArtist} ${left}` : left,
          };
        }
        return { artist: left, title: right, query: `${left} ${right}` };
      }
    }
  }

  return { artist: '', title: cleaned || rawTitle.trim(), query: cleaned || rawTitle.trim() };
}

/**
 * Extracts an 11-character YouTube video ID from standard watch, youtu.be, shorts, embed, or music URLs.
 */
export function extractYouTubeVideoId(input: string): string | null {
  const trimmed = input.trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) return trimmed;
  try {
    const url = new URL(trimmed);
    if (url.hostname === 'youtu.be') {
      const id = url.pathname.replace(/^\//, '').split('/')[0];
      return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (url.hostname.includes('youtube.com')) {
      const v = url.searchParams.get('v');
      if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
      const parts = url.pathname.split('/').filter(Boolean);
      if ((parts[0] === 'embed' || parts[0] === 'shorts' || parts[0] === 'live') && parts[1]) {
        return /^[a-zA-Z0-9_-]{11}$/.test(parts[1]) ? parts[1] : null;
      }
    }
  } catch {
    // Not a valid URL
  }
  return null;
}

/**
 * Extracts a YouTube playlist or radio mix ID (?list=...) from a YouTube URL, if present.
 */
export function extractYouTubePlaylistId(input: string): string | null {
  try {
    const url = new URL(input.trim());
    if (url.hostname.includes('youtube.com') || url.hostname === 'youtu.be') {
      const list = url.searchParams.get('list')?.trim();
      if (list && /^[a-zA-Z0-9_-]{8,}$/.test(list)) {
        return list;
      }
    }
  } catch {
    // Not a valid URL
  }
  return null;
}

/**
 * Converts plain un-timed lyrics into estimated evenly spaced timed lines across track duration
 * when LRCLIB only has plainLyrics (syncedLyrics: null).
 */
export function parsePlainLyricsToTimedLines(
  plainLyrics: string,
  durationSec = 180
): LrcLine[] {
  const rawLines = plainLyrics
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (rawLines.length === 0) return [];

  const totalMs = Math.max(30000, Math.round(durationSec * 1000));
  const introMs = Math.min(10000, Math.round(totalMs * 0.06));
  const outroMs = Math.min(10000, Math.round(totalMs * 0.06));
  const usableMs = Math.max(10000, totalMs - introMs - outroMs);
  const stepMs = usableMs / Math.max(1, rawLines.length);

  return rawLines.map((original, idx) => ({
    startTimeMs: Math.round(introMs + idx * stepMs),
    original,
  }));
}

export function buildCacheKey(videoId: string, targetLanguage: string): string {
  const normalizedId = videoId.trim().toLowerCase();
  const normalizedLang = targetLanguage.trim().toLowerCase();
  return `lyriclens:v1:${normalizedId}:${normalizedLang}`;
}

export type ExportFormat = 'txt' | 'md' | 'lrc';

export function exportTranscript(track: AnnotatedTrack | null, lines: AnnotatedLine[], format: ExportFormat): string {
  const title = track?.title || 'LyricLens Session';
  const artist = track?.artist ? ` — ${track.artist}` : '';

  if (format === 'lrc') {
    const header = [
      `[ti:${title}]`,
      track?.artist ? `[ar:${track.artist}]` : null,
      `[by:LyricLens (${track?.detectedLanguage || 'Auto'} -> ${track?.targetLanguage || 'English'})]`,
      '',
    ]
      .filter((l) => l !== null)
      .join('\n');

    const body = lines
      .map((line) => {
        const ts = `[${formatTimestamp(line.startTimeMs, true)}]`;
        const parts = [line.original];
        if (line.pronunciation) parts.push(`(${line.pronunciation})`);
        if (line.translation) parts.push(`— ${line.translation}`);
        return `${ts} ${parts.join(' ')}`;
      })
      .join('\n');

    return `${header}${body}`;
  }

  if (format === 'md') {
    const meta = track
      ? `> Detected: **${track.detectedLanguage}** (${track.pronunciationSystem}) · Target: **${track.targetLanguage}**\n\n`
      : '';
    const body = lines
      .map((line) => {
        const ts = `\`${formatTimestamp(line.startTimeMs)}\``;
        const rows = [`${ts} **${line.original}**`];
        if (line.pronunciation) rows.push(`  *${line.pronunciation}*`);
        if (line.translation) rows.push(`  ${line.translation}`);
        return rows.join('\n');
      })
      .join('\n\n');
    return `# ${title}${artist}\n\n${meta}${body}\n`;
  }

  const header = `${title}${artist}\n${'='.repeat(Math.min(60, (title + artist).length))}\n\n`;
  const body = lines
    .map((line) => {
      const ts = `[${formatTimestamp(line.startTimeMs)}]`;
      const rows = [`${ts} ${line.original}`];
      if (line.pronunciation) rows.push(`        ${line.pronunciation}`);
      if (line.translation) rows.push(`        ${line.translation}`);
      return rows.join('\n');
    })
    .join('\n\n');
  return `${header}${body}\n`;
}
