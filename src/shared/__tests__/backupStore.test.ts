import { describe, expect, it } from 'vitest';
import { createBackupPayload, mergeOverlayPreferences, parseBackupPayload } from '../backupStore.ts';
import { DEFAULT_OVERLAY_PREFS, type AnnotatedTrack } from '../types.ts';

describe('backupStore', () => {
  const sampleTrack: AnnotatedTrack = {
    cacheKey: 'lyriclens:v2:yt:Q90FkLGTBL0:vietnamese',
    videoId: 'yt:Q90FkLGTBL0',
    title: 'Ánh Đèn Phố Cũ',
    artist: 'Minh An',
    source: 'lrc',
    provider: 'lrclib',
    detectedLanguage: 'Vietnamese',
    pronunciationSystem: 'None',
    targetLanguage: 'Vietnamese',
    offsetMs: -250,
    lines: [
      {
        id: 'line-1',
        startTimeMs: 5000,
        original: 'Cơn mưa nhẹ rơi trên con phố quen',
        pronunciation: '',
        translation: '',
        isFinal: true,
      },
    ],
    cachedAt: 1700000000000,
  };

  it('round-trips valid backup payloads cleanly', () => {
    const payload = createBackupPayload({
      prefs: {
        ...DEFAULT_OVERLAY_PREFS,
        pronunciationStyle: 'karaoke',
        transitionStyle: 'focus',
        calmHighlight: false,
        lrclibOnly: true,
        size: { width: 700, bodyHeight: 340, barWidth: 900 },
      },
      songDisplayLayers: {
        'yt:Q90FkLGTBL0': {
          showOriginal: true,
          showPronunciation: false,
          showTranslation: false,
          updatedAt: 1700000000000,
        },
      },
      tracks: [sampleTrack],
    });

    const parsed = parseBackupPayload(JSON.stringify(payload));
    expect(parsed.tracks).toHaveLength(1);
    expect(parsed.tracks[0].title).toBe('Ánh Đèn Phố Cũ');
    expect(parsed.prefs?.pronunciationStyle).toBe('karaoke');
    expect(parsed.prefs?.transitionStyle).toBe('focus');
    expect(parsed.prefs?.calmHighlight).toBe(false);
    expect(parsed.prefs?.lrclibOnly).toBe(true);
    expect(parsed.prefs?.size).toEqual({ width: 700, bodyHeight: 340, barWidth: 900 });
    expect(parsed.songDisplayLayers['yt:Q90FkLGTBL0']?.showOriginal).toBe(true);
  });

  it('ignores crafted cacheKey fields and blocks prototype pollution keys on import', () => {
    const malicious = JSON.stringify({
      tracks: [
        {
          videoId: 'yt:abc12345678',
          targetLanguage: 'English',
          cacheKey: 'lyriclens_gemini_api_key',
          title: 'Malicious Attempt',
          lines: [{ startTimeMs: 0, original: 'Test line' }],
        },
      ],
      songDisplayLayers: {
        __proto__: { showOriginal: true },
        constructor: { showOriginal: true },
        'yt:abc12345678': { showOriginal: true, showPronunciation: true, showTranslation: false },
      },
    });

    const parsed = parseBackupPayload(malicious);
    expect(parsed.tracks[0].cacheKey).toBe('lyriclens:v1:yt:abc12345678:english');
    expect(Object.keys(parsed.songDisplayLayers)).toEqual(['yt:abc12345678']);
    expect(({} as Record<string, unknown>).showOriginal).toBeUndefined();
  });

  it('rejects oversized or malformed backup inputs and clamps preference values', () => {
    expect(() => parseBackupPayload('not-json')).toThrow(/Invalid JSON/);
    expect(() => parseBackupPayload('[]')).toThrow(/JSON object/);
    expect(() => parseBackupPayload('x'.repeat(10 * 1024 * 1024 + 5))).toThrow(/too large/);

    const parsed = parseBackupPayload(
      JSON.stringify({
        prefs: {
          fontScale: 99,
          opacity: -5,
          viewMode: 'subtitle',
          transitionStyle: 'invalid-mode',
          calmHighlight: 'yes',
          lrclibOnly: 'yes',
          size: { width: 50, bodyHeight: 9999, barWidth: 2000 },
        },
      })
    );
    const merged = mergeOverlayPreferences(DEFAULT_OVERLAY_PREFS, parsed.prefs);
    expect(merged.fontScale).toBe(1.4);
    expect(merged.opacity).toBe(0.25);
    expect(merged.viewMode).toBe('subtitle');
    expect(merged.transitionStyle).toBe('glide');
    expect(merged.calmHighlight).toBe(true);
    expect(merged.lrclibOnly).toBe(true);
    expect(merged.size).toEqual({ width: 340, bodyHeight: 720, barWidth: 1200 });
  });
});
