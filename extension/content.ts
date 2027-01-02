import { ShadowLyricsOverlay } from '../src/shared/shadowOverlayRenderer.ts';
import {
  buildCacheKey,
  cleanVideoTitle,
  parseLrc,
  parsePlainLyricsToTimedLines,
} from '../src/shared/lrcParser.ts';
import {
  buildInstantPronunciationMap,
  detectLyricsLanguageProfile,
  ensureReliablePronunciation,
  isCantoneseLanguageHint,
  isSameLanguageTrack,
} from '../src/shared/localPronunciation.ts';
import { isStaleNonNativeCachedTrack } from '../src/shared/lrcMatcher.ts';
import { maskSecretText } from '../src/shared/secretMask.ts';
import { parseIso8601DurationSec } from '../src/shared/timingSync.ts';
import {
  DEFAULT_OVERLAY_PREFS,
  type AnnotatedLine,
  type AnnotatedTrack,
  type LiveDebugLogEntry,
  type LiveSessionStatus,
  type LrclibTrack,
  type OverlayPreferences,
  type PipelineMode,
  type TrackDisplayLayers,
  type WordBreakdown,
  type YouTubeTranscriptionResponse,
} from '../src/shared/types.ts';
import {
  getCachedExtensionTrack,
  getExtensionOverlayPrefs,
  getExtensionSongDisplayLayers,
  saveCachedExtensionTrack,
  saveExtensionOverlayPrefs,
  saveExtensionSongDisplayLayers,
  updateCachedExtensionTrackOffset,
} from './storage.ts';

declare global {
  interface Window {
    __LYRICLENS_CONTENT_LOADED__?: boolean;
  }
}

if (!window.__LYRICLENS_CONTENT_LOADED__) {
  window.__LYRICLENS_CONTENT_LOADED__ = true;

  let overlay: ShadowLyricsOverlay | null = null;
  let overlayVisible = true;
  let mode: PipelineMode = 'lrc';
  let prefs: OverlayPreferences = { ...DEFAULT_OVERLAY_PREFS };
  let globalDefaultLayers: TrackDisplayLayers = {
    showOriginal: DEFAULT_OVERLAY_PREFS.showOriginal,
    showPronunciation: DEFAULT_OVERLAY_PREFS.showPronunciation,
    showTranslation: DEFAULT_OVERLAY_PREFS.showTranslation,
  };
  let activeTrack: AnnotatedTrack | null = null;
  let wasFromCache = false;
  let candidates: LrclibTrack[] = [];
  let noNativeMatchReason: string | undefined;
  let liveLines: AnnotatedLine[] = [];
  let interimText = '';
  let liveStatus: LiveSessionStatus = 'idle';
  let isLoading = false;
  let loadingLabel = '';
  let errorMsg: string | null = null;
  let currentRawLinesCount = 0;
  let currentCanonicalVideoId = '';
  let activeVideoEl: HTMLVideoElement | null = null;
  let rafId = 0;
  let liveClockTimerId = 0;
  let spaNavTimerId = 0;
  let contextInvalidated = false;
  let pipelineSeq = 0;
  let debugLogs: LiveDebugLogEntry[] = [];
  let lastKnownYouTubeMeta: { videoId: string; title: string; description: string } = {
    videoId: '',
    title: '',
    description: '',
  };
  let cachedPageTitle = '';
  let cachedPageTitleQueryHint = '';
  let cachedPageTitleAt = 0;
  let lastLoopPlaybackMs = -1;
  let lastLoopPaused: boolean | null = null;
  let lastLoopVideoId = '';
  let lastLoopPlaybackRate = 1;

  function isExtensionContextValid(): boolean {
    try {
      return Boolean(typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id);
    } catch {
      return false;
    }
  }

  function handleContextInvalidated(): void {
    if (contextInvalidated) return;
    contextInvalidated = true;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (liveClockTimerId) {
      window.clearInterval(liveClockTimerId);
      liveClockTimerId = 0;
    }
    if (spaNavTimerId) {
      window.clearInterval(spaNavTimerId);
      spaNavTimerId = 0;
    }
    window.removeEventListener('yt-navigate-finish', handleSpaNavigation);
    window.removeEventListener('popstate', handleSpaNavigation);
    document.removeEventListener('fullscreenchange', syncFullscreenMount);
    document.removeEventListener('webkitfullscreenchange', syncFullscreenMount);
    isLoading = false;
    loadingLabel = '';
    errorMsg = 'LyricLens extension was reloaded — refresh this tab (F5) to reconnect.';
    renderOverlay();
  }

  function formatRuntimeError(err: unknown): string {
    const raw = err instanceof Error ? err.message : String(err);
    if (/Extension context invalidated/i.test(raw) || !isExtensionContextValid()) {
      handleContextInvalidated();
      return 'LyricLens extension was reloaded — refresh this tab (F5) to reconnect.';
    }
    return maskSecretText(raw, [], 320);
  }

  function pushDebugLog(
    stage: LiveDebugLogEntry['stage'],
    level: LiveDebugLogEntry['level'],
    message: string,
    detail?: string
  ): void {
    debugLogs = [
      ...debugLogs.slice(-119),
      {
        id: `c-log-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        ts: Date.now(),
        stage,
        level,
        message,
        detail,
      },
    ];
    renderOverlay();
  }

  function parseClockTextToMs(raw: string | null | undefined): number | undefined {
    const cleaned = raw?.trim();
    if (!cleaned) return undefined;
    const parts = cleaned.split(':').map((n) => parseInt(n, 10));
    if (parts.some((n) => !Number.isFinite(n))) return undefined;
    if (parts.length === 2) return (parts[0] * 60 + parts[1]) * 1000;
    if (parts.length === 3) return (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000;
    return undefined;
  }

  function getYouTubeVideoIdFromPage(): string | null {
    try {
      const url = new URL(window.location.href);
      if (url.hostname.includes('youtube.com')) {
        const v = url.searchParams.get('v');
        if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
      }
    } catch {
      // Ignore
    }
    return null;
  }

  function getCanonicalVideoId(): string {
    try {
      const url = new URL(window.location.href);
      if (url.hostname.includes('youtube.com')) {
        const v = url.searchParams.get('v');
        if (v) return `yt:${v}`;
      }
      if (url.hostname.includes('open.spotify.com')) {
        const trackTitle = extractPageVideoTitle();
        return trackTitle ? `sp:${trackTitle.toLowerCase()}` : `sp:${url.pathname}`;
      }
      if (url.hostname.includes('soundcloud.com')) {
        const trackTitle = extractPageVideoTitle();
        return trackTitle ? `sc:${trackTitle.toLowerCase()}` : `sc:${url.pathname}`;
      }
      return `url:${url.origin}${url.pathname}`;
    } catch {
      return `url:${window.location.href}`;
    }
  }

  function isYouTubeWatchMetadataFresh(expectedVideoId: string | null): boolean {
    if (!expectedVideoId) return true;
    const watchMeta = document.querySelector<HTMLElement>('ytd-watch-metadata');
    const metaVid = watchMeta?.getAttribute('video-id')?.trim();
    if (metaVid) return metaVid === expectedVideoId;
    const watchFlexy = document.querySelector<HTMLElement>('ytd-watch-flexy');
    const flexyVid = watchFlexy?.getAttribute('video-id')?.trim();
    if (flexyVid) return flexyVid === expectedVideoId;
    return true;
  }

  function extractPageVideoTitle(expectedYtVideoId?: string | null): string {
    const host = window.location.hostname;
    if (host.includes('open.spotify.com')) {
      const titleEl = document.querySelector<HTMLElement>(
        '[data-testid="context-item-info-title"] a, [data-testid="nowplaying-track-link"]'
      );
      const artistEl = document.querySelector<HTMLElement>(
        '[data-testid="context-item-info-subtitles"] a, [data-testid="context-item-info-artist"]'
      );
      const t = titleEl?.textContent?.trim();
      const a = artistEl?.textContent?.trim();
      if (t) return a ? `${t} - ${a}` : t;
    }
    if (host.includes('soundcloud.com')) {
      const titleEl = document.querySelector<HTMLElement>(
        '.playbackSoundBadge__titleLink, .soundTitle__title span'
      );
      const artistEl = document.querySelector<HTMLElement>(
        '.playbackSoundBadge__lightLink, .soundTitle__username'
      );
      const t = titleEl?.getAttribute('title')?.trim() || titleEl?.textContent?.trim();
      const a = artistEl?.textContent?.trim();
      if (t) return a ? `${t} - ${a}` : t;
    }
    const ytId = expectedYtVideoId ?? getYouTubeVideoIdFromPage();
    if (host.includes('youtube.com') && !host.includes('music.youtube')) {
      if (isYouTubeWatchMetadataFresh(ytId)) {
        const ytHeading = document.querySelector<HTMLElement>(
          'ytd-watch-metadata h1 yt-formatted-string, h1.ytd-watch-metadata yt-formatted-string, h1.title yt-formatted-string'
        );
        const headingText = ytHeading?.textContent?.trim();
        if (headingText) return headingText;
      }
      // Fallback to player title link ONLY when its href matches the active videoId
      const playerTitleLink = document.querySelector<HTMLAnchorElement>('.ytp-title-link');
      const playerTitleText = playerTitleLink?.textContent?.trim();
      if (
        playerTitleText &&
        (!ytId || !playerTitleLink?.href || playerTitleLink.href.includes(`v=${ytId}`))
      ) {
        return playerTitleText;
      }
      const docTitle = document.title
        .replace(/^\(\d+\)\s*/, '')
        .replace(/\s*-\s*YouTube$/i, '')
        .trim();
      if (
        docTitle &&
        (!ytId ||
          !lastKnownYouTubeMeta.videoId ||
          lastKnownYouTubeMeta.videoId === ytId ||
          docTitle !== lastKnownYouTubeMeta.title)
      ) {
        return docTitle;
      }
      return '';
    }
    const ytHeading = document.querySelector<HTMLElement>(
      'h1.ytd-watch-metadata yt-formatted-string, h1.title yt-formatted-string, ytmusic-player-bar .title'
    );
    if (ytHeading?.textContent?.trim()) {
      return ytHeading.textContent.trim();
    }
    return document.title
      .replace(/^\(\d+\)\s*/, '')
      .replace(/\s*-\s*YouTube$/i, '')
      .trim();
  }

  function extractPageDescriptionText(expectedYtVideoId?: string | null): string {
    const host = window.location.hostname;
    const isYouTube = host.includes('youtube.com');
    const ytId = expectedYtVideoId ?? getYouTubeVideoIdFromPage();

    // On YouTube SPA pages, never read stale DOM descriptions before watch metadata matches the new videoId
    if (isYouTube && !host.includes('music.youtube') && ytId && !isYouTubeWatchMetadataFresh(ytId)) {
      return '';
    }

    const selectors = isYouTube
      ? [
          'ytd-watch-metadata #description-inline-expander',
          'ytd-watch-metadata ytd-text-inline-expander#description-inline-expander',
          'ytd-watch-metadata #snippet-text',
          'ytd-watch-metadata #attributed-snippet-text',
          'ytd-watch-metadata #description',
          '#description-inline-expander',
          '#meta-contents #description',
        ]
      : [
          '#description-inline-expander',
          '#snippet-text',
          '#attributed-snippet-text',
          '#meta-contents #description',
        ];

    for (const sel of selectors) {
      const el = document.querySelector<HTMLElement>(sel);
      const txt = (el?.innerText?.trim() || el?.textContent?.trim() || '').slice(0, 800);
      if (txt) {
        // Guard against SPA lag where the new video's description node still displays the previous video's text
        if (
          isYouTube &&
          ytId &&
          lastKnownYouTubeMeta.videoId &&
          lastKnownYouTubeMeta.videoId !== ytId &&
          lastKnownYouTubeMeta.description &&
          txt === lastKnownYouTubeMeta.description
        ) {
          return '';
        }
        return txt;
      }
    }

    // NEVER read <meta name="description"> on YouTube: YouTube is an SPA and keeps the first video's
    // server-rendered <meta name="description"> frozen in <head> across all subsequent song switches!
    if (!isYouTube) {
      const metaDesc = document
        .querySelector<HTMLMetaElement>('meta[name="description"]')
        ?.content?.trim();
      if (metaDesc) return metaDesc;
    }

    return '';
  }

  async function waitForYouTubeMetadataReady(
    expectedYtVideoId: string,
    mySeq: number,
    maxWaitMs = 2400
  ): Promise<void> {
    if (!window.location.hostname.includes('youtube.com') || window.location.hostname.includes('music.youtube')) {
      return;
    }
    const isSwitchingVideos =
      Boolean(lastKnownYouTubeMeta.videoId) && lastKnownYouTubeMeta.videoId !== expectedYtVideoId;
    const startedAt = Date.now();
    let freshSince = 0;

    while (Date.now() - startedAt < maxWaitMs) {
      if (mySeq !== pipelineSeq) return;
      const metaFresh = isYouTubeWatchMetadataFresh(expectedYtVideoId);
      const title = extractPageVideoTitle(expectedYtVideoId);
      const desc = extractPageDescriptionText(expectedYtVideoId);

      const titleReady =
        Boolean(title) && (!isSwitchingVideos || title !== lastKnownYouTubeMeta.title);
      if (metaFresh && titleReady) {
        if (!freshSince) freshSince = Date.now();
        const descReady =
          !isSwitchingVideos ||
          !lastKnownYouTubeMeta.description ||
          (Boolean(desc) && desc !== lastKnownYouTubeMeta.description) ||
          Date.now() - freshSince >= 550;
        if (descReady) return;
      }

      await new Promise((resolve) => window.setTimeout(resolve, 150));
    }
  }

  function findPrimaryVideoElement(): HTMLVideoElement | null {
    const videos = Array.from(document.querySelectorAll<HTMLVideoElement>('video'));
    if (videos.length === 0) return null;
    return (
      videos.find((v) => !v.paused && v.readyState >= 2) ||
      videos.sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0] ||
      null
    );
  }

  function isYouTubeAdPlaying(): boolean {
    if (!window.location.hostname.includes('youtube.com')) return false;
    return Boolean(
      document.querySelector('.html5-video-player.ad-showing, .html5-video-player.ad-interrupting')
    );
  }

  function getActivePlaybackTimeMs(): number {
    if (isYouTubeAdPlaying()) {
      return lastLoopPlaybackMs;
    }
    if (activeVideoEl && Number.isFinite(activeVideoEl.currentTime)) {
      return Math.round(activeVideoEl.currentTime * 1000);
    }
    const host = window.location.hostname;
    if (host.includes('open.spotify.com')) {
      const pos = document.querySelector<HTMLElement>('[data-testid="playback-position"]');
      const parsed = parseClockTextToMs(pos?.textContent);
      if (typeof parsed === 'number') return parsed;
    }
    if (host.includes('soundcloud.com')) {
      const pos = document.querySelector<HTMLElement>('.playbackTimeline__timePassed span:last-child');
      const parsed = parseClockTextToMs(pos?.textContent);
      if (typeof parsed === 'number') return parsed;
    }
    return 0;
  }

  function getActivePlaybackPaused(): boolean {
    if (isYouTubeAdPlaying()) return true;
    if (activeVideoEl) return activeVideoEl.paused;
    const host = window.location.hostname;
    if (host.includes('open.spotify.com')) {
      const btn = document.querySelector<HTMLButtonElement>('[data-testid="control-button-playpause"]');
      const label = btn?.getAttribute('aria-label') || '';
      if (/play/i.test(label) && !/pause/i.test(label)) return true;
      return false;
    }
    return false;
  }

  function getActivePlaybackRate(): number {
    if (activeVideoEl && Number.isFinite(activeVideoEl.playbackRate) && activeVideoEl.playbackRate > 0) {
      return Math.round(activeVideoEl.playbackRate * 100) / 100;
    }
    return 1;
  }

  function getActiveVideoDurationSec(): number | undefined {
    const adPlaying = isYouTubeAdPlaying();
    if (!adPlaying && activeVideoEl && Number.isFinite(activeVideoEl.duration) && activeVideoEl.duration > 5) {
      return Math.round(activeVideoEl.duration);
    }
    const host = window.location.hostname;
    if (host.includes('open.spotify.com')) {
      const dur = document.querySelector<HTMLElement>('[data-testid="playback-duration"]');
      const ms = parseClockTextToMs(dur?.textContent);
      if (ms && ms > 5000) return Math.round(ms / 1000);
    }
    if (host.includes('soundcloud.com')) {
      const dur = document.querySelector<HTMLElement>('.playbackTimeline__duration span:last-child');
      const ms = parseClockTextToMs(dur?.textContent);
      if (ms && ms > 5000) return Math.round(ms / 1000);
    }
    if (!adPlaying) {
      const durLabel = document.querySelector<HTMLElement>('.ytp-time-duration')?.textContent?.trim();
      const ms = parseClockTextToMs(durLabel);
      if (ms && ms > 5000) return Math.round(ms / 1000);
    }
    // Safe fallback during YouTube ads or before player duration hydrates
    const metaDur = document.querySelector<HTMLMetaElement>('meta[itemprop="duration"]')?.content;
    const isoSec = parseIso8601DurationSec(metaDur);
    if (isoSec) return isoSec;
    return undefined;
  }

  function getCachedPageTitle(forceRefresh = false): { pageTitle: string; queryHint: string } {
    const now = Date.now();
    if (!forceRefresh && cachedPageTitle && now - cachedPageTitleAt < 1500) {
      return { pageTitle: cachedPageTitle, queryHint: cachedPageTitleQueryHint };
    }
    const pageTitle = extractPageVideoTitle();
    if (pageTitle !== cachedPageTitle || !cachedPageTitleQueryHint) {
      cachedPageTitle = pageTitle;
      cachedPageTitleQueryHint = pageTitle ? cleanVideoTitle(pageTitle).title || pageTitle : '';
    }
    cachedPageTitleAt = now;
    return { pageTitle: cachedPageTitle, queryHint: cachedPageTitleQueryHint };
  }

  function renderOverlay(forceTitleRefresh = false): void {
    if (!overlay) return;
    const currentTimeMs = getActivePlaybackTimeMs();
    const lines = mode === 'live' ? liveLines : (activeTrack?.lines ?? []);
    const { pageTitle, queryHint } = getCachedPageTitle(forceTitleRefresh);

    lastLoopPlaybackMs = currentTimeMs;
    lastLoopPaused = getActivePlaybackPaused();
    lastLoopVideoId = currentCanonicalVideoId;
    const playbackRate = getActivePlaybackRate();
    lastLoopPlaybackRate = playbackRate;

    overlay.update({
      mode,
      track: activeTrack,
      lines,
      currentTimeMs,
      videoDurationSec: getActiveVideoDurationSec(),
      playbackRate,
      interimText: mode === 'live' ? interimText : '',
      liveStatus,
      isLoading,
      loadingLabel,
      error: errorMsg,
      isSavedFromCache: mode === 'lrc' && wasFromCache,
      candidates,
      searchQueryHint: activeTrack?.title || queryHint,
      noNativeMatchReason: mode === 'lrc' ? noNativeMatchReason : undefined,
      emptyPrompt:
        mode === 'lrc' && !activeTrack && !noNativeMatchReason && pageTitle
          ? `No saved lyrics yet for "${pageTitle}".`
          : undefined,
      emptyActionLabel:
        mode === 'lrc' && !activeTrack && !noNativeMatchReason
          ? 'Load & Save Lyrics for This Song'
          : undefined,
      debugLogs,
      prefs,
    });
  }

  function startPlaybackSyncLoop(): void {
    if (rafId) cancelAnimationFrame(rafId);
    let lastTickAt = 0;
    const loop = (now: number) => {
      if (contextInvalidated || !isExtensionContextValid()) {
        handleContextInvalidated();
        return;
      }
      // Run at ~12–15 Hz while playing (or immediately on seek/resume) and stay idle while paused
      if (now - lastTickAt >= 65) {
        lastTickAt = now;
        if (!activeVideoEl || !document.contains(activeVideoEl)) {
          activeVideoEl = findPrimaryVideoElement();
        }
        if (overlayVisible && (mode === 'lrc' || mode === 'live')) {
          const currentTimeMs = getActivePlaybackTimeMs();
          const paused = getActivePlaybackPaused();
          const playbackRate = getActivePlaybackRate();
          const timeMoved = Math.abs(currentTimeMs - lastLoopPlaybackMs) >= 45;
          const stateChanged =
            paused !== lastLoopPaused ||
            currentCanonicalVideoId !== lastLoopVideoId ||
            Math.abs(playbackRate - lastLoopPlaybackRate) > 0.01;
          if (timeMoved || stateChanged) {
            renderOverlay(false);
          }
        }
      }
      rafId = requestAnimationFrame(loop);
    };
    rafId = requestAnimationFrame(loop);
  }

  // Send real player clock heartbeats to offscreen tab-capture engine while Live Mode runs
  liveClockTimerId = window.setInterval(() => {
    if (contextInvalidated || !isExtensionContextValid()) {
      handleContextInvalidated();
      return;
    }
    if (mode === 'live' && (liveStatus === 'listening' || liveStatus === 'connecting')) {
      chrome.runtime
        .sendMessage({
          type: 'LYRICLENS_LIVE_CLOCK',
          videoTimeMs: getActivePlaybackTimeMs(),
          paused: getActivePlaybackPaused(),
          trackTitle: extractPageVideoTitle(),
          targetLanguage: prefs.targetLanguage,
        })
        .catch(() => {});
    }
  }, 750);

  async function annotateAndApplyLrclibMatch(
    match: LrclibTrack,
    videoId: string,
    mySeq: number,
    options?: { resetOffset?: boolean }
  ): Promise<void> {
    const isTimingEstimated = !match.syncedLyrics;
    const videoDuration = getActiveVideoDurationSec();
    const parsedLines = match.syncedLyrics
      ? parseLrc(match.syncedLyrics)
      : parsePlainLyricsToTimedLines(match.plainLyrics || '', match.duration || videoDuration || 180);

    if (parsedLines.length === 0) {
      throw new Error('Selected LRCLIB match contains no lyric lines.');
    }

    currentRawLinesCount = parsedLines.length;
    noNativeMatchReason = undefined;
    errorMsg = null;

    if (options?.resetOffset) {
      prefs = { ...prefs, offsetMs: 0 };
      void saveExtensionOverlayPrefs({ offsetMs: 0 });
    }

    // Zero-API same-language fast path (e.g., Vietnamese lyrics when targetLanguage is Vietnamese, or English -> English)
    const sameLangCheck = isSameLanguageTrack(parsedLines, prefs.targetLanguage, {
      title: match.trackName,
      artist: match.artistName,
    });
    if (sameLangCheck.isSame) {
      const directTrack: AnnotatedTrack = {
        cacheKey: buildCacheKey(videoId, prefs.targetLanguage),
        videoId,
        title: match.trackName,
        artist: match.artistName,
        source: 'lrc',
        provider: match.provider || 'lrclib',
        detectedLanguage: sameLangCheck.languageLabel,
        pronunciationSystem: 'None',
        targetLanguage: prefs.targetLanguage,
        offsetMs: prefs.offsetMs,
        displayLayers: {
          showOriginal: prefs.showOriginal,
          showPronunciation: prefs.showPronunciation,
          showTranslation: prefs.showTranslation,
        },
        lrclibId: match.id,
        durationSec: match.duration,
        isTimingEstimated,
        cachedAt: Date.now(),
        lines: parsedLines.map((l, i) => ({
          id: `${videoId}-direct-${match.id}-${i}-${l.startTimeMs}`,
          startTimeMs: l.startTimeMs,
          original: l.original,
          pronunciation: '',
          translation: '',
          isFinal: true,
        })),
      };
      await saveCachedExtensionTrack(directTrack);
      pushDebugLog(
        'lrc',
        'success',
        `Same-language ${sameLangCheck.languageLabel} track — loaded directly (0 AI calls)`,
        (directTrack.provider || 'lrclib').toUpperCase()
      );
      activeTrack = directTrack;
      wasFromCache = false;
      isLoading = false;
      loadingLabel = '';
      renderOverlay();
      return;
    }

    // Immediately display native lyrics + instant local pronunciation (<1ms for Mandarin/Korean/Japanese Kana)
    const instantPron = buildInstantPronunciationMap(parsedLines, {
      title: match.trackName,
      artist: match.artistName,
    });
    const langProfile = detectLyricsLanguageProfile(parsedLines, {
      title: match.trackName,
      artist: match.artistName,
    });
    activeTrack = {
      cacheKey: buildCacheKey(videoId, prefs.targetLanguage),
      videoId,
      title: match.trackName,
      artist: match.artistName,
      source: 'lrc',
      detectedLanguage: instantPron.detectedLanguage,
      pronunciationSystem: instantPron.pronunciationSystem,
      targetLanguage: prefs.targetLanguage,
      offsetMs: prefs.offsetMs,
      lrclibId: match.id,
      durationSec: match.duration,
      isTimingEstimated,
      cachedAt: Date.now(),
      lines: parsedLines.map((l, i) => ({
        id: `${videoId}-raw-${match.id}-${i}`,
        startTimeMs: l.startTimeMs,
        original: l.original,
        pronunciation: instantPron.byIndex[i] ?? '',
        translation: '',
        isFinal: true,
      })),
    };

    isLoading = true;
    wasFromCache = false;
    loadingLabel = `Translating ${parsedLines.length} lines into ${prefs.targetLanguage}...`;
    renderOverlay();

    const batchRes = await chrome.runtime.sendMessage({
      type: 'LYRICLENS_ANNOTATE_BATCH',
      lines: parsedLines,
      targetLanguage: prefs.targetLanguage,
      trackTitle: match.trackName,
      artist: match.artistName,
    });

    if (mySeq !== pipelineSeq) return;

    if (!batchRes?.ok || !batchRes.data) {
      throw new Error(batchRes?.error || 'Gemini batch annotation failed.');
    }

    const isCantonese =
      langProfile === 'zh-cantonese' ||
      isCantoneseLanguageHint(
        batchRes.data.detectedLanguage,
        batchRes.data.pronunciationSystem,
        match.trackName,
        match.artistName
      );
    const isMandarin = !isCantonese && langProfile === 'zh-mandarin';

    const track: AnnotatedTrack = {
      cacheKey: buildCacheKey(videoId, prefs.targetLanguage),
      videoId,
      title: match.trackName,
      artist: match.artistName,
      source: 'lrc',
      provider: match.provider || 'lrclib',
      detectedLanguage: isMandarin
        ? 'Mandarin Chinese'
        : batchRes.data.detectedLanguage || instantPron.detectedLanguage,
      pronunciationSystem: isMandarin
        ? 'Tone-marked Pinyin'
        : batchRes.data.pronunciationSystem || instantPron.pronunciationSystem,
      targetLanguage: prefs.targetLanguage,
      usedModel: batchRes.data.usedModel,
      offsetMs: prefs.offsetMs,
      displayLayers: {
        showOriginal: prefs.showOriginal,
        showPronunciation: prefs.showPronunciation,
        showTranslation: prefs.showTranslation,
      },
      lrclibId: match.id,
      durationSec: match.duration,
      isTimingEstimated,
      cachedAt: Date.now(),
      lines: batchRes.data.lines.map(
        (
          l: { startTimeMs: number; original: string; pronunciation: string; translation: string },
          i: number
        ) => ({
          id: `${videoId}-${match.id}-${i}-${l.startTimeMs}`,
          startTimeMs: l.startTimeMs,
          original: l.original,
          pronunciation: ensureReliablePronunciation(
            l.original,
            l.pronunciation,
            isCantonese ? undefined : instantPron.byIndex[i],
            {
              detectedLanguage: batchRes.data.detectedLanguage,
              pronunciationSystem: batchRes.data.pronunciationSystem,
              title: match.trackName,
              artist: match.artistName,
            }
          ),
          translation: l.translation,
          isFinal: true,
        })
      ),
    };

    await saveCachedExtensionTrack(track);
    pushDebugLog(
      'gemini',
      'success',
      `Annotated ${track.lines.length} lines into ${prefs.targetLanguage}`,
      `${track.usedModel || 'gemini'} · ${(track.provider || 'lrclib').toUpperCase()}`
    );
    activeTrack = track;
    wasFromCache = false;
    isLoading = false;
    loadingLabel = '';
    renderOverlay();
  }

  async function resolveLayersForSong(
    videoId: string,
    cached?: AnnotatedTrack | null
  ): Promise<TrackDisplayLayers> {
    const saved = (await getExtensionSongDisplayLayers(videoId)) ?? cached?.displayLayers;
    if (saved) return saved;
    return { ...globalDefaultLayers };
  }

  async function restoreSavedSongIfPresent(videoId: string): Promise<'restored' | 'stale' | 'miss'> {
    const cached = await getCachedExtensionTrack(videoId, prefs.targetLanguage);
    if (!cached) return 'miss';

    const ytId = getYouTubeVideoIdFromPage();
    const metaFresh = !ytId || isYouTubeWatchMetadataFresh(ytId);
    const pageTitle = metaFresh ? extractPageVideoTitle(ytId) : '';
    const descText = metaFresh ? extractPageDescriptionText(ytId) : '';
    if (ytId && metaFresh && pageTitle) {
      lastKnownYouTubeMeta = {
        videoId: ytId,
        title: pageTitle,
        description: descText,
      };
    }

    // Auto-repair stale translated fan-sub caches on subtitled uploads (only when current video's metadata is fresh)
    if (pageTitle && isStaleNonNativeCachedTrack(cached, pageTitle, descText)) {
      return 'stale';
    }

    const layers = await resolveLayersForSong(videoId, cached);
    activeTrack = cached;
    wasFromCache = true;
    noNativeMatchReason = undefined;
    currentRawLinesCount = cached.lines.length;
    isLoading = false;
    loadingLabel = '';
    errorMsg = null;
    prefs = { ...prefs, offsetMs: cached.offsetMs ?? 0, ...layers };
    renderOverlay();
    return 'restored';
  }

  async function runYouTubeAiTranscriptionInContent(
    ytVideoId: string,
    canonicalId: string,
    mySeq: number,
    reason?: string
  ): Promise<void> {
    mode = 'lrc';
    errorMsg = null;
    noNativeMatchReason = undefined;
    activeTrack = null;
    wasFromCache = false;
    isLoading = true;
    const startedAt = Date.now();
    loadingLabel = reason
      ? 'Custom cover/mashup detected — transcribing YouTube video with Gemini...'
      : 'No database LRC found — transcribing YouTube video with Gemini...';
    renderOverlay();

    pushDebugLog(
      'gemini',
      'info',
      `Starting automatic Gemini video transcription for yt:${ytVideoId}`,
      reason || `Target: ${prefs.targetLanguage}`
    );

    const progressTimer = window.setInterval(() => {
      if (mySeq !== pipelineSeq || !isLoading) return;
      const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
      loadingLabel = `Transcribing YouTube video with Gemini → ${prefs.targetLanguage} (${elapsedSec}s)...`;
      renderOverlay();
    }, 2000);

    try {
      const pageTitle = extractPageVideoTitle();
      const res = await chrome.runtime.sendMessage({
        type: 'LYRICLENS_TRANSCRIBE_YOUTUBE',
        videoId: ytVideoId,
        targetLanguage: prefs.targetLanguage,
        trackTitle: pageTitle,
      });

      if (mySeq !== pipelineSeq) return;

      if (!res?.ok || !res.data) {
        throw new Error(res?.error || 'Gemini YouTube video transcription failed.');
      }

      const data = res.data as YouTubeTranscriptionResponse;
      const track: AnnotatedTrack = {
        cacheKey: buildCacheKey(canonicalId, prefs.targetLanguage),
        videoId: canonicalId,
        title: pageTitle || `YouTube Video (${ytVideoId})`,
        artist: 'YouTube AI Transcription',
        source: 'lrc',
        provider: 'youtube-ai',
        detectedLanguage: data.detectedLanguage,
        pronunciationSystem: data.pronunciationSystem,
        targetLanguage: prefs.targetLanguage,
        usedModel: data.usedModel,
        offsetMs: 0,
        displayLayers: {
          showOriginal: prefs.showOriginal,
          showPronunciation: prefs.showPronunciation,
          showTranslation: prefs.showTranslation,
        },
        durationSec: data.durationSec,
        isTimingEstimated: false,
        isInstrumental: data.isInstrumental,
        cachedAt: Date.now(),
        lines: data.lines.map((l, i) => ({
          id: `${canonicalId}-ytai-${i}-${l.startTimeMs}`,
          startTimeMs: l.startTimeMs,
          original: l.original,
          pronunciation: l.pronunciation,
          translation: l.translation,
          isFinal: true,
        })),
      };

      prefs = { ...prefs, offsetMs: 0 };
      void saveExtensionOverlayPrefs({ offsetMs: 0 });
      await saveCachedExtensionTrack(track);

      activeTrack = track;
      currentRawLinesCount = track.lines.length;
      wasFromCache = false;
      isLoading = false;
      loadingLabel = '';

      pushDebugLog(
        'gemini',
        'success',
        track.isInstrumental
          ? 'Detected instrumental track (no vocals) — cached'
          : `AI transcribed ${track.lines.length} synced lines (${track.detectedLanguage})`,
        track.usedModel || 'gemini-helium'
      );
      renderOverlay();
    } catch (err) {
      if (mySeq !== pipelineSeq) return;
      isLoading = false;
      loadingLabel = '';
      errorMsg = formatRuntimeError(err);
      pushDebugLog('gemini', 'error', errorMsg);
      renderOverlay();
    } finally {
      window.clearInterval(progressTimer);
    }
  }

  async function runModeAPipeline(
    manualTitle?: string,
    manualArtist?: string,
    options?: { forceFetch?: boolean }
  ): Promise<void> {
    const mySeq = ++pipelineSeq;
    mode = 'lrc';
    errorMsg = null;
    noNativeMatchReason = undefined;
    const videoId = getCanonicalVideoId();
    const ytVideoId = getYouTubeVideoIdFromPage();
    currentCanonicalVideoId = videoId;

    // 1. Check per-song chrome.storage.local cache first (0 API calls on replay!)
    if (!manualTitle && !options?.forceFetch) {
      const status = await restoreSavedSongIfPresent(videoId);
      if (status === 'restored' || mySeq !== pipelineSeq) return;
    }

    // Wait for YouTube's SPA watch metadata (title + description) to bind to the new videoId
    if (ytVideoId && !manualTitle) {
      await waitForYouTubeMetadataReady(ytVideoId, mySeq);
      if (mySeq !== pipelineSeq) return;
    }

    const rawTitle = manualTitle || extractPageVideoTitle(ytVideoId);
    const descriptionText = manualTitle ? '' : extractPageDescriptionText(ytVideoId);
    if (ytVideoId && !manualTitle && rawTitle) {
      lastKnownYouTubeMeta = {
        videoId: ytVideoId,
        title: rawTitle,
        description: descriptionText,
      };
    }
    const parsedTitle = cleanVideoTitle(rawTitle);
    const trackName = parsedTitle.title || rawTitle;
    const artistName = manualArtist || parsedTitle.artist;

    wasFromCache = false;
    isLoading = true;
    loadingLabel = `Finding native synced lyrics for "${trackName}"...`;
    renderOverlay();

    try {
      const videoDuration = getActiveVideoDurationSec();
      pushDebugLog(
        'lrc',
        'info',
        `Searching synced lyrics for "${trackName}"`,
        videoDuration ? `Duration ${videoDuration}s` : undefined
      );

      const lrcRes = await chrome.runtime.sendMessage({
        type: 'LYRICLENS_LOOKUP_LRC',
        trackName,
        artistName,
        duration: videoDuration,
        query: parsedTitle.query,
        rawTitle,
        descriptionText,
        videoId: ytVideoId || undefined,
      });

      if (mySeq !== pipelineSeq) return;

      if (Array.isArray(lrcRes?.trace)) {
        for (const step of lrcRes.trace as string[]) {
          pushDebugLog('lrc', 'info', step);
        }
      }

      candidates = Array.isArray(lrcRes?.candidates) ? (lrcRes.candidates as LrclibTrack[]) : [];

      if (!lrcRes?.ok || (!lrcRes.match?.syncedLyrics && !lrcRes.match?.plainLyrics)) {
        if (ytVideoId && lrcRes?.recommendAiVideo) {
          await runYouTubeAiTranscriptionInContent(
            ytVideoId,
            videoId,
            mySeq,
            (lrcRes?.customArrangementReason || lrcRes?.noNativeSyncedReason) as string | undefined
          );
          return;
        }
        isLoading = false;
        loadingLabel = '';
        activeTrack = null;
        noNativeMatchReason =
          (lrcRes?.noNativeSyncedReason as string | undefined) ||
          'No native-language synced LRC found across LRCLIB / Kugou / NetEase. Click AI Transcribe Video or Start Live Listening.';
        pushDebugLog('lrc', 'warn', noNativeMatchReason);
        renderOverlay();
        return;
      }

      await annotateAndApplyLrclibMatch(lrcRes.match as LrclibTrack, videoId, mySeq, {
        resetOffset: Boolean(options?.forceFetch),
      });
    } catch (err) {
      if (mySeq !== pipelineSeq) return;
      isLoading = false;
      loadingLabel = '';
      errorMsg = formatRuntimeError(err);
      renderOverlay();
    }
  }

  async function handleSongTransition(isInitialMount = false): Promise<void> {
    const nextVideoId = getCanonicalVideoId();
    if (!isInitialMount && nextVideoId === currentCanonicalVideoId) {
      return;
    }

    currentCanonicalVideoId = nextVideoId;
    cachedPageTitle = '';
    cachedPageTitleQueryHint = '';
    cachedPageTitleAt = 0;
    pipelineSeq += 1;
    activeTrack = null;
    wasFromCache = false;
    candidates = [];
    noNativeMatchReason = undefined;
    liveLines = [];
    interimText = '';
    currentRawLinesCount = 0;
    isLoading = false;
    loadingLabel = '';
    errorMsg = null;
    const nextSongLayers = await resolveLayersForSong(nextVideoId);
    if (nextVideoId !== currentCanonicalVideoId) return;
    prefs = { ...prefs, offsetMs: 0, ...nextSongLayers };
    activeVideoEl = findPrimaryVideoElement();
    renderOverlay(true);

    const host = window.location.hostname;
    const isSupportedMusicSurface =
      window.location.pathname === '/watch' ||
      host.includes('music.youtube') ||
      host.includes('open.spotify.com') ||
      host.includes('soundcloud.com');
    if (!isSupportedMusicSurface) {
      return;
    }

    // 1. Restore instantly if saved (or auto-repair if a legacy translated fan-sub cache was detected)
    const status = await restoreSavedSongIfPresent(nextVideoId);
    if (status === 'restored') return;
    if (status === 'stale') {
      const seqAtSchedule = pipelineSeq;
      window.setTimeout(() => {
        if (seqAtSchedule === pipelineSeq && getCanonicalVideoId() === nextVideoId) {
          void runModeAPipeline(undefined, undefined, { forceFetch: true });
        }
      }, 600);
      return;
    }

    // 2. If unsaved, only auto-fetch on playlist switch when user enabled autoFetchNewSongs
    if (overlayVisible && prefs.autoFetchNewSongs) {
      const seqAtSchedule = pipelineSeq;
      window.setTimeout(() => {
        if (seqAtSchedule === pipelineSeq && getCanonicalVideoId() === nextVideoId) {
          void runModeAPipeline();
        }
      }, 900);
    }
  }

  async function mountOverlay(): Promise<void> {
    // Remove any orphaned shadow host left behind by a previously reloaded extension context
    document.querySelectorAll('#lyriclens-shadow-host').forEach((el) => el.remove());

    prefs = await getExtensionOverlayPrefs();
    globalDefaultLayers = {
      showOriginal: prefs.showOriginal,
      showPronunciation: prefs.showPronunciation,
      showTranslation: prefs.showTranslation,
    };
    activeVideoEl = findPrimaryVideoElement();
    currentCanonicalVideoId = getCanonicalVideoId();

    overlay = new ShadowLyricsOverlay(
      document.documentElement,
      {
        onUpdatePrefs: (partial) => {
          const hasLayerChange =
            typeof partial.showOriginal === 'boolean' ||
            typeof partial.showPronunciation === 'boolean' ||
            typeof partial.showTranslation === 'boolean';

          prefs = {
            ...prefs,
            ...partial,
            position: partial.position ? { ...partial.position } : prefs.position,
          };

          if (hasLayerChange && currentCanonicalVideoId) {
            const nextLayers: TrackDisplayLayers = {
              showOriginal: prefs.showOriginal,
              showPronunciation: prefs.showPronunciation,
              showTranslation: prefs.showTranslation,
            };
            void saveExtensionSongDisplayLayers(
              currentCanonicalVideoId,
              nextLayers,
              prefs.targetLanguage
            );
            if (activeTrack && activeTrack.videoId === currentCanonicalVideoId) {
              activeTrack = { ...activeTrack, displayLayers: nextLayers };
            }
            // Persist any non-layer fields globally without overwriting global default layers
            const nonLayerPartial: Partial<OverlayPreferences> = { ...partial };
            delete nonLayerPartial.showOriginal;
            delete nonLayerPartial.showPronunciation;
            delete nonLayerPartial.showTranslation;
            if (Object.keys(nonLayerPartial).length > 0) {
              void saveExtensionOverlayPrefs(nonLayerPartial);
            }
          } else {
            if (hasLayerChange) {
              globalDefaultLayers = {
                showOriginal: prefs.showOriginal,
                showPronunciation: prefs.showPronunciation,
                showTranslation: prefs.showTranslation,
              };
            }
            void saveExtensionOverlayPrefs(partial);
          }

          if (typeof partial.offsetMs === 'number' && currentCanonicalVideoId) {
            void updateCachedExtensionTrackOffset(
              currentCanonicalVideoId,
              prefs.targetLanguage,
              partial.offsetMs
            );
          }
          renderOverlay();
        },
        onTargetLanguageChange: (lang) => {
          prefs = { ...prefs, targetLanguage: lang };
          void saveExtensionOverlayPrefs({ targetLanguage: lang });
          if (mode === 'lrc' && (currentRawLinesCount > 0 || activeTrack)) {
            void runModeAPipeline();
          } else {
            renderOverlay();
          }
        },
        onSeekToMs: (ms) => {
          const vid = activeVideoEl || findPrimaryVideoElement();
          if (vid) {
            vid.currentTime = Math.max(0, ms) / 1000;
            renderOverlay();
          }
        },
        onSetPlaybackRate: (rate) => {
          const vid = activeVideoEl || findPrimaryVideoElement();
          if (vid) {
            const clamped = Math.max(0.25, Math.min(2, rate));
            vid.playbackRate = clamped;
            renderOverlay();
          }
        },
        onLoadCurrentSong: () => {
          void runModeAPipeline(undefined, undefined, { forceFetch: true });
        },
        onRefreshSong: () => {
          void runModeAPipeline(undefined, undefined, { forceFetch: true });
        },
        onSelectCandidate: (candidate) => {
          const mySeq = ++pipelineSeq;
          const videoId = getCanonicalVideoId();
          currentCanonicalVideoId = videoId;
          mode = 'lrc';
          void annotateAndApplyLrclibMatch(candidate, videoId, mySeq, { resetOffset: true }).catch(
            (err) => {
              if (mySeq !== pipelineSeq) return;
              isLoading = false;
              loadingLabel = '';
              errorMsg = err instanceof Error ? err.message : String(err);
              renderOverlay();
            }
          );
        },
        onManualSearchLrclib: async (query) => {
          const res = await chrome.runtime.sendMessage({
            type: 'LYRICLENS_SEARCH_LRC_MANUAL',
            query,
            duration: getActiveVideoDurationSec(),
          });
          if (res?.ok && Array.isArray(res.results)) {
            candidates = res.results as LrclibTrack[];
            renderOverlay();
            return candidates;
          }
          return [];
        },
        onSaveCustomTimings: (updatedLines, options) => {
          if (!activeTrack) return;
          const shouldResetOffset = options?.resetOffset !== false;
          const nextOffsetMs = shouldResetOffset ? 0 : prefs.offsetMs;
          const updatedTrack: AnnotatedTrack = {
            ...activeTrack,
            isTimingEstimated: false,
            offsetMs: nextOffsetMs,
            lines: updatedLines,
            cachedAt: Date.now(),
          };
          activeTrack = updatedTrack;
          currentRawLinesCount = updatedLines.length;
          if (shouldResetOffset) {
            prefs = { ...prefs, offsetMs: 0 };
            void saveExtensionOverlayPrefs({ offsetMs: 0 });
          }
          void saveCachedExtensionTrack(updatedTrack);
          pushDebugLog(
            'sync',
            'success',
            options?.reason === 'edit'
              ? `Saved inline lyric edit (${updatedLines.length} lines)`
              : options?.reason === 'drift-sync'
                ? `Saved 2-point drift calibration (${updatedLines.length} lines)`
                : `Saved Tap-to-Sync timestamps (${updatedLines.length} lines)`
          );
          renderOverlay();
        },
        onLookupWord: async ({ word, line }) => {
          const res = await chrome.runtime.sendMessage({
            type: 'LYRICLENS_LOOKUP_WORD',
            word,
            line,
            targetLanguage: prefs.targetLanguage,
            trackTitle: activeTrack?.title || extractPageVideoTitle(),
          });
          if (!res?.ok || !res.data) {
            throw new Error(res?.error || 'Word lookup failed.');
          }
          return res.data as WordBreakdown;
        },
        onAnnotateLine: async ({ line, previousLines }) => {
          const res = await chrome.runtime.sendMessage({
            type: 'LYRICLENS_ANNOTATE_LINE',
            line,
            previousLines,
            targetLanguage: prefs.targetLanguage,
          });
          if (!res?.ok || !res.data) {
            throw new Error(res?.error || 'AI line re-translation failed.');
          }
          return {
            pronunciation: String(res.data.pronunciation ?? ''),
            translation: String(res.data.translation ?? ''),
          };
        },
        onToggleVisible: () => {
          overlayVisible = !overlayVisible;
          overlay?.setVisible(overlayVisible);
          renderOverlay();
        },
        onClearDebugLogs: () => {
          debugLogs = [];
          renderOverlay();
        },
        onStartLiveMode: () => {
          pushDebugLog('audio', 'info', 'Requesting Chrome Tab Audio capture...');
          void chrome.runtime
            .sendMessage({
              type: 'LYRICLENS_START_LIVE',
              targetLanguage: prefs.targetLanguage,
              videoTimeMs: getActivePlaybackTimeMs(),
              trackTitle: extractPageVideoTitle(),
            })
            .then((res) => {
              if (!res?.ok && res?.error) {
                errorMsg = String(res.error);
                pushDebugLog('audio', 'error', errorMsg);
                renderOverlay();
              }
            })
            .catch((err) => {
              errorMsg = err instanceof Error ? err.message : 'Unable to start live audio capture.';
              pushDebugLog('audio', 'error', errorMsg);
              renderOverlay();
            });
        },
        onTranscribeYouTubeVideo: () => {
          const ytId = getYouTubeVideoIdFromPage();
          if (!ytId) {
            errorMsg = 'AI Video Transcription is available on YouTube watch pages.';
            renderOverlay();
            return;
          }
          const mySeq = ++pipelineSeq;
          const canonicalId = getCanonicalVideoId();
          currentCanonicalVideoId = canonicalId;
          void runYouTubeAiTranscriptionInContent(ytId, canonicalId, mySeq);
        },
        onClose: () => {
          overlayVisible = false;
          overlay?.setVisible(false);
        },
      },
      { positionMode: 'fixed' }
    );

    renderOverlay();
    startPlaybackSyncLoop();
    void handleSongTransition(true);
  }

  function handleSpaNavigation(): void {
    if (contextInvalidated || !isExtensionContextValid()) {
      handleContextInvalidated();
      return;
    }
    void handleSongTransition(false);
  }

  function syncFullscreenMount(): void {
    if (!overlay) return;
    const fsEl =
      document.fullscreenElement ||
      (document as Document & { webkitFullscreenElement?: Element | null }).webkitFullscreenElement;
    const nextMount = fsEl instanceof HTMLElement ? fsEl : document.documentElement;
    overlay.attachToMountTarget(nextMount);
  }

  document.addEventListener('fullscreenchange', syncFullscreenMount);
  document.addEventListener('webkitfullscreenchange', syncFullscreenMount);

  window.addEventListener('yt-navigate-finish', handleSpaNavigation);
  window.addEventListener('popstate', handleSpaNavigation);
  spaNavTimerId = window.setInterval(handleSpaNavigation, 800);

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id) {
      return false;
    }
    switch (message?.type) {
      case 'LYRICLENS_PING':
        sendResponse({ ok: true });
        return false;

      case 'LYRICLENS_GET_PLAYBACK_INFO':
        sendResponse({
          ok: true,
          videoTimeMs: getActivePlaybackTimeMs(),
          paused: getActivePlaybackPaused(),
          trackTitle: extractPageVideoTitle(),
          durationSec: getActiveVideoDurationSec(),
        });
        return false;

      case 'LYRICLENS_DEBUG_LOG':
        if (message.entry) {
          debugLogs = [...debugLogs.slice(-119), message.entry as LiveDebugLogEntry];
          renderOverlay();
        }
        return false;

      case 'LYRICLENS_TOGGLE_OVERLAY':
        overlayVisible =
          typeof message.visible === 'boolean' ? message.visible : !overlayVisible;
        overlay?.setVisible(overlayVisible);
        renderOverlay();
        sendResponse({ ok: true, visible: overlayVisible });
        return false;

      case 'LYRICLENS_TRIGGER_LRC_SEARCH':
        overlayVisible = true;
        overlay?.setVisible(true);
        if (message.targetLanguage) {
          prefs = { ...prefs, targetLanguage: message.targetLanguage };
        }
        void runModeAPipeline(message.title, message.artist, { forceFetch: Boolean(message.title) });
        sendResponse({ ok: true });
        return false;

      case 'LYRICLENS_LIVE_STATUS':
        mode = 'live';
        overlayVisible = true;
        overlay?.setVisible(true);
        liveStatus = message.status as LiveSessionStatus;
        errorMsg = message.error ?? null;
        noNativeMatchReason = undefined;
        if (liveStatus === 'connecting') {
          liveLines = [];
          interimText = '';
        }
        renderOverlay();
        return false;

      case 'LYRICLENS_LIVE_INTERIM':
        mode = 'live';
        interimText = String(message.text ?? '');
        renderOverlay();
        return false;

      case 'LYRICLENS_LIVE_FINAL': {
        mode = 'live';
        const line = message.line as AnnotatedLine;
        const idx = liveLines.findIndex((l) => l.id === line.id);
        if (idx >= 0) {
          liveLines[idx] = line;
        } else {
          liveLines.push(line);
          liveLines.sort((a, b) => a.startTimeMs - b.startTimeMs);
        }
        const videoId = getCanonicalVideoId();
        const savedLiveTrack: AnnotatedTrack = {
          cacheKey: buildCacheKey(videoId, prefs.targetLanguage),
          videoId,
          title: extractPageVideoTitle() || 'Live Tab Capture',
          artist: 'Live Tab Capture',
          source: 'live',
          detectedLanguage:
            message.detectedLanguage || activeTrack?.detectedLanguage || 'Auto-detect',
          pronunciationSystem:
            message.pronunciationSystem || activeTrack?.pronunciationSystem || 'Auto',
          targetLanguage: prefs.targetLanguage,
          offsetMs: prefs.offsetMs,
          lines: [...liveLines],
          cachedAt: Date.now(),
        };
        activeTrack = savedLiveTrack;
        void saveCachedExtensionTrack(savedLiveTrack);
        renderOverlay();
        return false;
      }

      default:
        return false;
    }
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return;
    if (changes.lyriclens_overlay_prefs?.newValue) {
      const updated = changes.lyriclens_overlay_prefs.newValue as Partial<OverlayPreferences>;
      prefs = {
        ...prefs,
        pronunciationStyle: updated.pronunciationStyle ?? prefs.pronunciationStyle,
        transitionStyle: updated.transitionStyle ?? prefs.transitionStyle,
        calmHighlight: updated.calmHighlight ?? prefs.calmHighlight,
        autoFetchNewSongs: updated.autoFetchNewSongs ?? prefs.autoFetchNewSongs,
        lrclibOnly: updated.lrclibOnly ?? prefs.lrclibOnly,
        autoHideControls: updated.autoHideControls ?? prefs.autoHideControls,
        fontScale: updated.fontScale ?? prefs.fontScale,
        opacity: updated.opacity ?? prefs.opacity,
        viewMode: updated.viewMode ?? prefs.viewMode,
        size: updated.size,
      };
      renderOverlay();
    }
  });

  void mountOverlay().then(() => {
    syncFullscreenMount();
  });
}
