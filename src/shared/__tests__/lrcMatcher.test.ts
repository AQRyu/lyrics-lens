import { describe, expect, it } from 'vitest';
import {
  extractNativeQueriesFromText,
  hasNativeAsianScript,
  isSubtitledForeignUpload,
  rankLrclibCandidates,
} from '../lrcMatcher.ts';
import type { LrclibTrack } from '../types.ts';

describe('lrcMatcher', () => {
  it('never picks unrelated Chinese lyrics for a 100% Vietnamese cover video', () => {
    const vietnameseCandidate: LrclibTrack = {
      id: 101,
      trackName: 'Viên Đá Nhỏ',
      artistName: 'Hải Băng',
      duration: 245,
      syncedLyrics: '[00:05.00]Vờ vô tư nhưng lao đao biết mấy khi thấy em buồn\n[00:10.00]Mình anh nơi đây mang bao nỗi nhớ về em',
      provider: 'lrclib',
    };
    const unrelatedChineseCandidate: LrclibTrack = {
      id: 202,
      trackName: '小石头',
      artistName: '田江宇',
      duration: 244,
      syncedLyrics: '[00:05.00]我多么希望一直做小石头\n[00:10.00]陪在你身边不走',
      provider: 'kugou',
    };

    const ranked = rankLrclibCandidates([unrelatedChineseCandidate, vietnameseCandidate], {
      rawTitle: 'Viên Đá Nhỏ (R&B Ver.) - Tịch Dương Cover | Thanh xuân của thế hệ 8x,9x...',
      expectedTitle: 'Viên Đá Nhỏ',
      durationSec: 246,
      preferNativeScript: false,
    });

    expect(ranked.match?.id).toBe(101);
  });

  it('rejects unrelated CJK candidates completely when only CJK tracks exist for a Vietnamese song', () => {
    const unrelatedChineseCandidate: LrclibTrack = {
      id: 202,
      trackName: '小石头',
      artistName: '田江宇',
      duration: 244,
      syncedLyrics: '[00:05.00]我多么希望一直做小石头\n[00:10.00]陪在你身边不走',
      provider: 'kugou',
    };

    const ranked = rankLrclibCandidates([unrelatedChineseCandidate], {
      rawTitle: 'Viên Đá Nhỏ (R&B Ver.) - Tịch Dương Cover',
      expectedTitle: 'Viên Đá Nhỏ',
      durationSec: 246,
      preferNativeScript: false,
    });

    expect(ranked.match).toBeNull();
  });

  it('identifies subtitled Asian uploads and extracts native script queries', () => {
    const raw = '[Vietsub + Pinyin] 我借人间二两墨 - L (桃籽), 周林枫';
    expect(isSubtitledForeignUpload(raw)).toBe(true);
    expect(hasNativeAsianScript(raw)).toBe(true);
    const extracted = extractNativeQueriesFromText(raw);
    expect(extracted.queries.some((q) => q.includes('我借人间二两墨'))).toBe(true);
  });
});
