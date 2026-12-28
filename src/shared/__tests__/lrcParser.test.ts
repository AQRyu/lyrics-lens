import { describe, expect, it } from 'vitest';
import {
  buildCacheKey,
  cleanVideoTitle,
  extractYouTubeVideoId,
  findActiveLineIndex,
  formatTimestamp,
  parseLrc,
  parsePlainLyricsToTimedLines,
} from '../lrcParser.ts';

describe('lrcParser', () => {
  it('parses standard and multi-timestamp LRC lines in chronological order', () => {
    const raw = `
[ti:Test Song]
[00:12.50][00:45.00]Chorus line
[00:05.10]First verse line
[00:08.00]
    `;
    const lines = parseLrc(raw);
    expect(lines).toEqual([
      { startTimeMs: 5100, original: 'First verse line' },
      { startTimeMs: 12500, original: 'Chorus line' },
      { startTimeMs: 45000, original: 'Chorus line' },
    ]);
  });

  it('extracts 11-char YouTube IDs from watch, share, embed, shorts, and raw IDs while rejecting invalid inputs', () => {
    expect(extractYouTubeVideoId('https://www.youtube.com/watch?v=Q90FkLGTBL0&list=RDQ90')).toBe('Q90FkLGTBL0');
    expect(extractYouTubeVideoId('https://youtu.be/Q90FkLGTBL0?t=12')).toBe('Q90FkLGTBL0');
    expect(extractYouTubeVideoId('https://www.youtube.com/shorts/Q90FkLGTBL0')).toBe('Q90FkLGTBL0');
    expect(extractYouTubeVideoId('Q90FkLGTBL0')).toBe('Q90FkLGTBL0');
    expect(extractYouTubeVideoId('https://evil.example/watch?v=notvalid')).toBeNull();
    expect(extractYouTubeVideoId('http://169.254.169.254/latest/meta-data/')).toBeNull();
  });

  it('finds active line index with positive and negative timing offsets', () => {
    const lines = [
      { startTimeMs: 2000 },
      { startTimeMs: 6000 },
      { startTimeMs: 10000 },
    ];
    expect(findActiveLineIndex(lines, 1500, 0)).toBe(-1);
    expect(findActiveLineIndex(lines, 2000, 0)).toBe(0);
    expect(findActiveLineIndex(lines, 5800, 500)).toBe(1);
    expect(findActiveLineIndex(lines, 6200, -500)).toBe(0);
  });

  it('cleans noisy YouTube titles and formats timestamps cleanly', () => {
    const cleaned = cleanVideoTitle('Viên Đá Nhỏ (R&B Ver.) - Tịch Dương Cover | Official MV');
    expect(cleaned.query.toLowerCase()).toContain('viên đá nhỏ');
    expect(formatTimestamp(75400)).toBe('01:15');
    expect(formatTimestamp(75400, true)).toBe('01:15.40');
    expect(buildCacheKey('yt:Q90FkLGTBL0', 'Vietnamese')).toBe('lyriclens:v1:yt:q90fklgtbl0:vietnamese');
  });

  it('distributes plain lyrics evenly across track duration', () => {
    const timed = parsePlainLyricsToTimedLines('Line 1\n\nLine 2\nLine 3', 90);
    expect(timed).toHaveLength(3);
    expect(timed[0].startTimeMs).toBeLessThan(timed[1].startTimeMs);
    expect(timed[1].startTimeMs).toBeLessThan(timed[2].startTimeMs);
  });
});
