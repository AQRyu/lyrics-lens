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
      trackName: 'Ánh Đèn Phố Cũ',
      artistName: 'Minh An',
      duration: 245,
      syncedLyrics:
        '[00:05.00]Cơn mưa nhẹ rơi trên con phố quen chiều nay\n[00:10.00]Ngọn đèn vàng hắt bóng theo bước chân người đi',
      provider: 'lrclib',
    };
    const unrelatedChineseCandidate: LrclibTrack = {
      id: 202,
      trackName: '秋风夜雨',
      artistName: '林晨宇',
      duration: 244,
      syncedLyrics: '[00:05.00]细雨落在石板街的灯笼下\n[00:10.00]微风吹散了远方的思念',
      provider: 'kugou',
    };

    const ranked = rankLrclibCandidates([unrelatedChineseCandidate, vietnameseCandidate], {
      rawTitle: 'Ánh Đèn Phố Cũ (R&B Ver.) - Nam Phương Cover | Acoustic Session',
      expectedTitle: 'Ánh Đèn Phố Cũ',
      durationSec: 246,
      preferNativeScript: false,
    });

    expect(ranked.match?.id).toBe(101);
  });

  it('rejects unrelated CJK candidates completely when only CJK tracks exist for a Vietnamese song', () => {
    const unrelatedChineseCandidate: LrclibTrack = {
      id: 202,
      trackName: '秋风夜雨',
      artistName: '林晨宇',
      duration: 244,
      syncedLyrics: '[00:05.00]细雨落在石板街的灯笼下\n[00:10.00]微风吹散了远方的思念',
      provider: 'kugou',
    };

    const ranked = rankLrclibCandidates([unrelatedChineseCandidate], {
      rawTitle: 'Ánh Đèn Phố Cũ (R&B Ver.) - Nam Phương Cover',
      expectedTitle: 'Ánh Đèn Phố Cũ',
      durationSec: 246,
      preferNativeScript: false,
    });

    expect(ranked.match).toBeNull();
  });

  it('identifies subtitled Asian uploads and extracts native script queries', () => {
    const raw = '[Vietsub + Pinyin] 台北夜雨月光 - 林晨宇 (Lin Chen-Yu)';
    expect(isSubtitledForeignUpload(raw)).toBe(true);
    expect(hasNativeAsianScript(raw)).toBe(true);
    const extracted = extractNativeQueriesFromText(raw);
    expect(extracted.queries.some((q) => q.includes('台北夜雨月光'))).toBe(true);
  });
});
