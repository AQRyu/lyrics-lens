import { describe, expect, it } from 'vitest';
import {
  buildInstantPronunciationMap,
  detectLyricsLanguageProfile,
  ensureReliablePronunciation,
  formatPronunciationForStyle,
  generateLocalPinyinLine,
  isSameLanguageTrack,
  romanizeJapaneseKanaLine,
  romanizeKoreanLine,
} from '../localPronunciation.ts';

describe('localPronunciation', () => {
  it('generates tone-marked Pinyin for Mandarin Chinese lines', () => {
    const pinyin = generateLocalPinyinLine('我爱你');
    expect(pinyin.toLowerCase()).toContain('wǒ');
    expect(pinyin.toLowerCase()).toContain('nǐ');
  });

  it('romanizes Korean Hangul lines accurately in standard and karaoke styles', () => {
    const standard = romanizeKoreanLine('사랑해');
    expect(standard).toContain('sa');
    expect(standard).toContain('rang');

    const karaoke = formatPronunciationForStyle(standard, 'karaoke', 'Korean');
    expect(karaoke).toBe('sa-rang-hae');
  });

  it('romanizes Japanese Kana and preserves Hepburn macrons without misclassifying as Pinyin', () => {
    const romaji = romanizeJapaneseKanaLine('ありがとう');
    expect(romaji).toBe('arigatou');

    const styled = formatPronunciationForStyle(
      'arigatō gozaimasu',
      'karaoke',
      'Japanese Hepburn Romaji'
    );
    expect(styled).toBe('a-ri-ga-too go-zai-ma-su');
  });

  it('detects same-language Vietnamese and English tracks for zero-API fast path', () => {
    const viLines = [
      { original: 'Cơn mưa nhẹ rơi trên con phố quen chiều nay' },
      { original: 'Ngọn đèn vàng hắt bóng theo bước chân người đi' },
    ];
    expect(isSameLanguageTrack(viLines, 'Vietnamese').isSame).toBe(true);
    expect(isSameLanguageTrack(viLines, 'English').isSame).toBe(false);

    const enLines = [
      { original: 'Lantern light flickers softly over the harbor road' },
      { original: 'Evening wind carries quiet melodies across the bay' },
    ];
    expect(isSameLanguageTrack(enLines, 'English').isSame).toBe(true);
    expect(isSameLanguageTrack(enLines, 'Vietnamese').isSame).toBe(false);
  });

  it('builds instant pronunciation map for Mandarin and suppresses pronunciation for Latin lyrics', () => {
    const zhLines = [
      { startTimeMs: 0, original: '明月几时有' },
      { startTimeMs: 4000, original: '把酒问青天' },
    ];
    expect(detectLyricsLanguageProfile(zhLines)).toBe('zh-mandarin');
    const instant = buildInstantPronunciationMap(zhLines);
    expect(instant.byIndex[0].length).toBeGreaterThan(3);

    expect(ensureReliablePronunciation('Hello world', 'he-lo world')).toBe('');
  });
});
