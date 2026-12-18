import type {
  BatchAnnotationResponse,
  LrcLine,
  LrclibTrack,
  SingleLineAnnotationResponse,
} from '../shared/types.ts';

export async function lookupLrclibTrack(params: {
  trackName?: string;
  artistName?: string;
  duration?: number;
  query?: string;
}): Promise<{ match: LrclibTrack | null; candidates: LrclibTrack[] }> {
  const qs = new URLSearchParams();
  if (params.trackName) qs.set('track_name', params.trackName);
  if (params.artistName) qs.set('artist_name', params.artistName);
  if (params.duration) qs.set('duration', String(Math.round(params.duration)));
  if (params.query) qs.set('q', params.query);

  const res = await fetch(`/api/lrclib/lookup?${qs.toString()}`);
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `LRCLIB lookup failed (${res.status})`);
  }
  return data;
}

export async function searchLrclib(query: string): Promise<LrclibTrack[]> {
  const qs = new URLSearchParams({ q: query });
  const res = await fetch(`/api/lrclib/search?${qs.toString()}`);
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `LRCLIB search failed (${res.status})`);
  }
  return data.results ?? [];
}

export async function annotateLyricsBatch(params: {
  lines: LrcLine[];
  targetLanguage: string;
  trackTitle?: string;
  artist?: string;
}): Promise<BatchAnnotationResponse> {
  const res = await fetch('/api/annotate/batch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `Batch annotation failed (${res.status})`);
  }
  return data;
}

export async function annotateSingleLiveLine(params: {
  line: string;
  previousLines: string[];
  targetLanguage: string;
}): Promise<SingleLineAnnotationResponse> {
  const res = await fetch('/api/annotate/line', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `Line annotation failed (${res.status})`);
  }
  return data;
}
