import { ShadowLyricsOverlay } from '../src/shared/shadowOverlayRenderer.ts';
import {
  buildCacheKey,
  cleanVideoTitle,
  parseLrc,
  parsePlainLyricsToTimedLines,
} from '../src/shared/lrcParser.ts';
import { buildInstantPronunciationMap } from '../src/shared/localPronunciation.ts';
import {
  DEFAULT_OVERLAY_PREFS,
  type AnnotatedLine,
  type AnnotatedTrack,
  type LiveSessionStatus,
  type OverlayPreferences,
  type PipelineMode,
} from '../src/shared/types.ts';
import {
  getCachedExtensionTrack,
  getExtensionOverlayPrefs,
  saveCachedExtensionTrack,
  saveExtensionOverlayPrefs,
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
  let activeTrack: AnnotatedTrack | null = null;
  let wasFromCache = false;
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
  let pipelineSeq = 0;

  function getCanonicalVideoId(): string {
    try {
      const url = new URL(window.location.href);
      if (url.hostname.includes('youtube.com')) {
        const v = url.searchParams.get('v');
        if (v) return `yt:${v}`;
      }
      return `url:${url.origin}${url.pathname}`;
    } catch {
      return `url:${window.location.href}`;
    }
  }

  function extractPageVideoTitle(): string {
    const ytHeading = document.querySelector<HTMLElement>(
      'h1.ytd-watch-metadata yt-formatted-string, h1.title yt-formatted-string, ytmusic-player-bar .title'
    );
    if (ytHeading?.textContent?.trim()) {
      return ytHeading.textContent.trim();
    }
    return document.title.replace(/\s*-\s*YouTube$/i, '').trim();
  }

  function findPrimaryVideoElement(): HTMLVideoElement | null {
    const videos = Array.from(document.querySelectorAll<HTMLVideoElement>('video'));
    if (videos.length === 0) return null;
    // Prefer largest visible playing video
    return (
      videos.find((v) => !v.paused && v.readyState >= 2) ||
      videos.sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0] ||
      null
    );
  }

  function renderOverlay(): void {
    if (!overlay) return;
    const currentTimeMs = activeVideoEl ? activeVideoEl.currentTime * 1000 : 0;
    const lines = mode === 'live' ? liveLines : (activeTrack?.lines ?? []);
    const pageTitle = extractPageVideoTitle();

    overlay.update({
      mode,
      track: activeTrack,
      lines,
      currentTimeMs,
      interimText: mode === 'live' ? interimText : '',
      liveStatus,
      isLoading,
      loadingLabel,
      error: errorMsg,
      isSavedFromCache: mode === 'lrc' && wasFromCache,
      emptyPrompt:
        mode === 'lrc' && !activeTrack && pageTitle
          ? `No saved lyrics yet for "${pageTitle}".`
          : undefined,
      emptyActionLabel:
        mode === 'lrc' && !activeTrack ? 'Load & Save Lyrics for This Song' : undefined,
      prefs,
    });
  }

  function startPlaybackSyncLoop(): void {
    if (rafId) cancelAnimationFrame(rafId);
    const loop = () => {
      if (!activeVideoEl || !document.contains(activeVideoEl)) {
        activeVideoEl = findPrimaryVideoElement();
      }
      if (overlayVisible && mode === 'lrc' && activeVideoEl) {
        renderOverlay();
      }
      rafId = requestAnimationFrame(loop);
    };
    rafId = requestAnimationFrame(loop);
  }

  async function restoreSavedSongIfPresent(videoId: string): Promise<boolean> {
    const cached = await getCachedExtensionTrack(videoId, prefs.targetLanguage);
    if (!cached) return false;

    activeTrack = cached;
    wasFromCache = true;
    currentRawLinesCount = cached.lines.length;
    isLoading = false;
    loadingLabel = '';
    errorMsg = null;
    prefs = { ...prefs, offsetMs: cached.offsetMs ?? 0 };
    renderOverlay();
    return true;
  }

  async function runModeAPipeline(
    manualTitle?: string,
    manualArtist?: string,
    options?: { forceFetch?: boolean }
  ): Promise<void> {
    const mySeq = ++pipelineSeq;
    mode = 'lrc';
    errorMsg = null;
    const videoId = getCanonicalVideoId();
    currentCanonicalVideoId = videoId;
    const rawTitle = manualTitle || extractPageVideoTitle();
    const parsedTitle = cleanVideoTitle(rawTitle);
    const trackName = parsedTitle.title || rawTitle;
    const artistName = manualArtist || parsedTitle.artist;

    // 1. Check per-song chrome.storage.local cache first (0 API calls on replay!)
    if (!manualTitle && !options?.forceFetch) {
      const restored = await restoreSavedSongIfPresent(videoId);
      if (restored || mySeq !== pipelineSeq) return;
    }

    wasFromCache = false;
    isLoading = true;
    loadingLabel = `Fetching lyrics for "${trackName}"...`;
    renderOverlay();

    try {
      const videoDuration =
        activeVideoEl && Number.isFinite(activeVideoEl.duration)
          ? Math.round(activeVideoEl.duration)
          : undefined;

      const lrcRes = await chrome.runtime.sendMessage({
        type: 'LYRICLENS_LOOKUP_LRC',
        trackName,
        artistName,
        duration: videoDuration,
        query: parsedTitle.query,
        rawTitle,
      });

      if (mySeq !== pipelineSeq) return;

      if (!lrcRes?.ok || (!lrcRes.match?.syncedLyrics && !lrcRes.match?.plainLyrics)) {
        isLoading = false;
        loadingLabel = '';
        errorMsg =
          'No lyrics found on LRCLIB for this video. Open the LyricLens popup to start Live Tab Audio listening.';
        renderOverlay();
        return;
      }

      const parsedLines = lrcRes.match.syncedLyrics
        ? parseLrc(lrcRes.match.syncedLyrics as string)
        : parsePlainLyricsToTimedLines(
            lrcRes.match.plainLyrics as string,
            lrcRes.match.duration || videoDuration || 180
          );
      currentRawLinesCount = parsedLines.length;

      // Immediately display lyrics + instant tone-marked Pinyin for Chinese tracks while Gemini translates
      const instantPron = buildInstantPronunciationMap(parsedLines);
      activeTrack = {
        cacheKey: buildCacheKey(videoId, prefs.targetLanguage),
        videoId,
        title: lrcRes.match.trackName || trackName,
        artist: lrcRes.match.artistName || artistName,
        source: 'lrc',
        detectedLanguage: instantPron.detectedLanguage,
        pronunciationSystem: instantPron.pronunciationSystem,
        targetLanguage: prefs.targetLanguage,
        offsetMs: prefs.offsetMs,
        cachedAt: Date.now(),
        lines: parsedLines.map((l, i) => ({
          id: `${videoId}-raw-${i}`,
          startTimeMs: l.startTimeMs,
          original: l.original,
          pronunciation: instantPron.byIndex[i] ?? '',
          translation: '',
          isFinal: true,
        })),
      };

      loadingLabel = `Translating ${parsedLines.length} lines into ${prefs.targetLanguage}...`;
      renderOverlay();

      const batchRes = await chrome.runtime.sendMessage({
        type: 'LYRICLENS_ANNOTATE_BATCH',
        lines: parsedLines,
        targetLanguage: prefs.targetLanguage,
        trackTitle: lrcRes.match.trackName || trackName,
        artist: lrcRes.match.artistName || artistName,
      });

      if (mySeq !== pipelineSeq) return;

      if (!batchRes?.ok || !batchRes.data) {
        throw new Error(batchRes?.error || 'Gemini batch annotation failed.');
      }

      const track: AnnotatedTrack = {
        cacheKey: buildCacheKey(videoId, prefs.targetLanguage),
        videoId,
        title: lrcRes.match.trackName || trackName,
        artist: lrcRes.match.artistName || artistName,
        source: 'lrc',
        detectedLanguage: batchRes.data.detectedLanguage || instantPron.detectedLanguage,
        pronunciationSystem: batchRes.data.pronunciationSystem || instantPron.pronunciationSystem,
        targetLanguage: prefs.targetLanguage,
        usedModel: batchRes.data.usedModel,
        offsetMs: prefs.offsetMs,
        cachedAt: Date.now(),
        lines: batchRes.data.lines.map(
          (
            l: { startTimeMs: number; original: string; pronunciation: string; translation: string },
            i: number
          ) => ({
            id: `${videoId}-${i}-${l.startTimeMs}`,
            startTimeMs: l.startTimeMs,
            original: l.original,
            pronunciation: l.pronunciation?.trim() || instantPron.byIndex[i] || '',
            translation: l.translation,
            isFinal: true,
          })
        ),
      };

      await saveCachedExtensionTrack(track);
      activeTrack = track;
      wasFromCache = false;
      isLoading = false;
      loadingLabel = '';
      renderOverlay();
    } catch (err) {
      if (mySeq !== pipelineSeq) return;
      isLoading = false;
      loadingLabel = '';
      errorMsg = err instanceof Error ? err.message : String(err);
      renderOverlay();
    }
  }

  async function handleSongTransition(isInitialMount = false): Promise<void> {
    const nextVideoId = getCanonicalVideoId();
    if (!isInitialMount && nextVideoId === currentCanonicalVideoId) {
      // Ignore query-only URL changes like &index=3, &t=45s, &list=... on the exact same song!
      return;
    }

    currentCanonicalVideoId = nextVideoId;
    pipelineSeq += 1; // Cancel any stale in-flight fetch from previous song
    activeTrack = null;
    wasFromCache = false;
    liveLines = [];
    interimText = '';
    currentRawLinesCount = 0;
    isLoading = false;
    loadingLabel = '';
    errorMsg = null;
    prefs = { ...prefs, offsetMs: 0 };
    activeVideoEl = findPrimaryVideoElement();
    renderOverlay();

    if (window.location.pathname !== '/watch' && !window.location.hostname.includes('music.youtube')) {
      return;
    }

    // 1. ALWAYS restore instantly if this song was previously saved (0 API calls!)
    const restored = await restoreSavedSongIfPresent(nextVideoId);
    if (restored) return;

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
    prefs = await getExtensionOverlayPrefs();
    activeVideoEl = findPrimaryVideoElement();
    currentCanonicalVideoId = getCanonicalVideoId();

    overlay = new ShadowLyricsOverlay(
      document.documentElement,
      {
        onUpdatePrefs: (partial) => {
          prefs = {
            ...prefs,
            ...partial,
            position: partial.position ? { ...partial.position } : prefs.position,
          };
          void saveExtensionOverlayPrefs(partial);
          // Persist per-song timing offset when user adjusts -0.5s / +0.5s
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
            vid.currentTime = ms / 1000;
            renderOverlay();
          }
        },
        onLoadCurrentSong: () => {
          void runModeAPipeline(undefined, undefined, { forceFetch: true });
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
    // Instantly restore saved lyrics for this video if already cached
    void handleSongTransition(true);
  }

  function handleSpaNavigation(): void {
    void handleSongTransition(false);
  }

  // Handle YouTube SPA / playlist transitions via yt-navigate-finish + canonical videoId polling
  window.addEventListener('yt-navigate-finish', handleSpaNavigation);
  window.addEventListener('popstate', handleSpaNavigation);
  window.setInterval(handleSpaNavigation, 800);

  // Listen for messages from popup & background worker
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    switch (message?.type) {
      case 'LYRICLENS_PING':
        sendResponse({ ok: true });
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
        }
        const videoId = getCanonicalVideoId();
        const savedLiveTrack: AnnotatedTrack = {
          cacheKey: buildCacheKey(videoId, prefs.targetLanguage),
          videoId,
          title: extractPageVideoTitle() || 'Live Tab Capture',
          artist: 'Live Tab Capture',
          source: 'live',
          detectedLanguage: message.detectedLanguage || activeTrack?.detectedLanguage || 'Auto-detect',
          pronunciationSystem:
            message.pronunciationSystem || activeTrack?.pronunciationSystem || 'Auto',
          targetLanguage: prefs.targetLanguage,
          offsetMs: prefs.offsetMs,
          lines: [...liveLines],
          cachedAt: Date.now(),
        };
        activeTrack = savedLiveTrack;
        // Persist live-transcribed song per canonical videoId so replaying it restores instantly
        void saveCachedExtensionTrack(savedLiveTrack);
        renderOverlay();
        return false;
      }

      default:
        return false;
    }
  });

  void mountOverlay();
}
