import type { LrclibTrack } from './types.ts';

const LRC_TIMESTAMP_LINE = /\[\d{1,2}:\d{2}(?:\.\d{1,3})?\]/;

/**
 * Universal UTF-8 Base64 decoder that works identically in Node.js and Chrome MV3 service workers.
 */
function decodeBase64Utf8(base64: string): string {
  const clean = base64.replace(/\s+/g, '');
  if (!clean) return '';
  if (typeof atob === 'function') {
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder('utf-8').decode(bytes);
  }
  return Buffer.from(clean, 'base64').toString('utf8');
}

/**
 * Cleans BOMs and boilerplate copyright disclaimers from Kugou / NetEase LRC files
 * while preserving real timestamped singing lines verbatim.
 */
function cleanProviderLrc(raw: string): string {
  return raw
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((line) => {
      const trimmed = line.trim();
      if (!trimmed) return false;
      if (/未经著作权人许可|不得翻唱|版权所有|纯音乐，请欣赏/.test(trimmed)) return false;
      return true;
    })
    .join('\n')
    .trim();
}

function hashToPositiveInt(seed: string, offset: number): number {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return offset + (Math.abs(hash) % 90_000_000);
}

/**
 * Searches Kugou Music (pure HTTPS) for synced Chinese / Asian .lrc tracks.
 * Returns normalized LrclibTrack objects with provider: 'kugou' and offset numeric IDs
 * so they never collide with LRCLIB numeric IDs.
 */
export async function searchKugouSyncedLyrics(
  query: string,
  durationSec?: number,
  maxTracks = 4
): Promise<LrclibTrack[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  try {
    const searchUrl = `https://mobiles.kugou.com/api/v3/search/song?format=json&keyword=${encodeURIComponent(
      trimmed
    )}&page=1&pagesize=8`;
    const searchRes = await fetch(searchUrl, {
      credentials: 'omit',
      signal: AbortSignal.timeout(4500),
    });
    if (!searchRes.ok) return [];
    const searchJson = (await searchRes.json()) as {
      data?: {
        info?: Array<{
          songname?: string;
          singername?: string;
          album_name?: string;
          duration?: number;
          hash?: string;
        }>;
      };
    };

    const songs = (searchJson?.data?.info ?? []).filter((s) => Boolean(s.hash && s.songname));
    if (songs.length === 0) return [];

    if (durationSec && durationSec > 0) {
      songs.sort(
        (a, b) =>
          Math.abs((a.duration || 0) - durationSec) - Math.abs((b.duration || 0) - durationSec)
      );
    }

    const picked = songs.slice(0, maxTracks);
    const settled = await Promise.all(
      picked.map(async (song, idx): Promise<LrclibTrack | null> => {
        try {
          const krcUrl = `https://krcs.kugou.com/search?ver=1&man=yes&client=mobi&keyword=${encodeURIComponent(
            song.songname || trimmed
          )}&duration=${Math.round((song.duration || 180) * 1000)}&hash=${encodeURIComponent(
            song.hash || ''
          )}`;
          const krcRes = await fetch(krcUrl, {
            credentials: 'omit',
            signal: AbortSignal.timeout(4000),
          });
          if (!krcRes.ok) return null;
          const krcJson = (await krcRes.json()) as {
            candidates?: Array<{ id?: string; accesskey?: string; duration?: number }>;
          };
          const cand = krcJson?.candidates?.[0];
          if (!cand?.id || !cand?.accesskey) return null;

          const dlUrl = `https://lyrics.kugou.com/download?ver=1&client=pc&id=${encodeURIComponent(
            cand.id
          )}&accesskey=${encodeURIComponent(cand.accesskey)}&fmt=lrc&charset=utf8`;
          const dlRes = await fetch(dlUrl, {
            credentials: 'omit',
            signal: AbortSignal.timeout(4000),
          });
          if (!dlRes.ok) return null;
          const dlJson = (await dlRes.json()) as { content?: string };
          if (!dlJson?.content) return null;

          const decoded = cleanProviderLrc(decodeBase64Utf8(dlJson.content));
          if (!decoded || !LRC_TIMESTAMP_LINE.test(decoded)) return null;

          const plainLyrics = decoded
            .replace(/\[\d{1,2}:\d{2}(?:\.\d{1,3})?\]/g, '')
            .replace(/^\[[a-z]+:.*?\]\r?\n?/gim, '')
            .trim();

          return {
            id: hashToPositiveInt(`${song.hash || cand.id}:${idx}`, 700_000_000),
            trackName: song.songname || trimmed,
            artistName: song.singername || '',
            albumName: song.album_name || undefined,
            duration: song.duration || (cand.duration ? Math.round(cand.duration / 1000) : undefined),
            syncedLyrics: decoded,
            plainLyrics,
            provider: 'kugou',
          };
        } catch {
          return null;
        }
      })
    );

    return settled.filter((t): t is LrclibTrack => t !== null);
  } catch {
    return [];
  }
}

/**
 * Searches NetEase Cloud Music (pure HTTPS) for synced Chinese / Asian .lrc tracks.
 * Returns normalized LrclibTrack objects with provider: 'netease'.
 */
export async function searchNeteaseSyncedLyrics(
  query: string,
  durationSec?: number,
  maxTracks = 4
): Promise<LrclibTrack[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  try {
    const searchUrl = `https://music.163.com/api/search/get/web?s=${encodeURIComponent(
      trimmed
    )}&type=1&limit=8&offset=0`;
    const searchRes = await fetch(searchUrl, {
      credentials: 'omit',
      headers: {
        Referer: 'https://music.163.com/',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      },
      signal: AbortSignal.timeout(4500),
    });
    if (!searchRes.ok) return [];
    const searchJson = (await searchRes.json()) as {
      result?: {
        songs?: Array<{
          id?: number;
          name?: string;
          duration?: number;
          artists?: Array<{ name?: string }>;
          album?: { name?: string };
        }>;
      };
    };

    const songs = (searchJson?.result?.songs ?? []).filter((s) => Boolean(s.id && s.name));
    if (songs.length === 0) return [];

    if (durationSec && durationSec > 0) {
      songs.sort(
        (a, b) =>
          Math.abs(Math.round((a.duration || 0) / 1000) - durationSec) -
          Math.abs(Math.round((b.duration || 0) / 1000) - durationSec)
      );
    }

    const picked = songs.slice(0, maxTracks);
    const settled = await Promise.all(
      picked.map(async (song): Promise<LrclibTrack | null> => {
        try {
          const lyricUrl = `https://music.163.com/api/song/lyric?id=${song.id}&lv=1&kv=1&tv=-1`;
          const lyricRes = await fetch(lyricUrl, {
            credentials: 'omit',
            headers: {
              Referer: 'https://music.163.com/',
              'User-Agent':
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
            },
            signal: AbortSignal.timeout(4000),
          });
          if (!lyricRes.ok) return null;
          const lyricJson = (await lyricRes.json()) as { lrc?: { lyric?: string } };
          const rawLrc = lyricJson?.lrc?.lyric;
          if (!rawLrc) return null;

          const cleaned = cleanProviderLrc(rawLrc);
          if (!cleaned || !LRC_TIMESTAMP_LINE.test(cleaned)) return null;

          const plainLyrics = cleaned
            .replace(/\[\d{1,2}:\d{2}(?:\.\d{1,3})?\]/g, '')
            .replace(/^\[[a-z]+:.*?\]\r?\n?/gim, '')
            .trim();

          return {
            id: hashToPositiveInt(String(song.id), 800_000_000),
            trackName: song.name || trimmed,
            artistName: (song.artists ?? [])
              .map((a) => a.name)
              .filter(Boolean)
              .join(' / '),
            albumName: song.album?.name || undefined,
            duration: song.duration ? Math.round(song.duration / 1000) : undefined,
            syncedLyrics: cleaned,
            plainLyrics,
            provider: 'netease',
          };
        } catch {
          return null;
        }
      })
    );

    return settled.filter((t): t is LrclibTrack => t !== null);
  } catch {
    return [];
  }
}

/**
 * Queries Kugou and NetEase in parallel across the top prioritized query strings and deduplicates hits.
 */
export async function searchSecondarySyncedProviders(
  queries: string[],
  durationSec?: number
): Promise<LrclibTrack[]> {
  const uniqueQueries = Array.from(
    new Set(queries.map((q) => q.trim()).filter((q) => q.length >= 2))
  ).slice(0, 2);
  if (uniqueQueries.length === 0) return [];

  const allHits: LrclibTrack[] = [];
  const seen = new Set<string>();

  for (const q of uniqueQueries) {
    const [kugouHits, neteaseHits] = await Promise.all([
      searchKugouSyncedLyrics(q, durationSec, 4),
      searchNeteaseSyncedLyrics(q, durationSec, 4),
    ]);

    for (const track of [...kugouHits, ...neteaseHits]) {
      const key = `${track.provider}:${track.id}`;
      if (!seen.has(key)) {
        seen.add(key);
        allHits.push(track);
      }
    }

    if (allHits.length >= 6) break;
  }

  return allHits;
}
