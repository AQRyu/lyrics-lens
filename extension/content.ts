import { ShadowLyricsOverlay } from '../src/shared/shadowOverlayRenderer.ts';
import {
  buildCacheKey,
  cleanVideoTitle,
  parseLrc,
  parsePlainLyricsToTimedLines,
} from '../src/shared/lrcParser.ts';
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
  let liveLines: AnnotatedLine[] = [];
  let interimText = '';
  let liveStatus: LiveSessionStatus = 'idle';
  let isLoading = false;
  let loadingLabel = '';
  let errorMsg: string | null = null;
  let currentRawLrc = '';
  let currentUrl = window.location.href;
  let activeVideoEl: HTMLVideoElement | null = null;
  let rafId = 0;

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

  async function runModeAPipeline(manualTitle?: string, manualArtist?: string): Promise<void> {
    mode = 'lrc';
    errorMsg = null;
    const videoId = getCanonicalVideoId();
    const rawTitle = manualTitle || extractPageVideoTitle();
    const parsedTitle = cleanVideoTitle(rawTitle);
    const trackName = parsedTitle.title || rawTitle;
    const artistName = manualArtist || parsedTitle.artist;

    // 1. Check chrome.storage.local cache first
    const cached = await getCachedExtensionTrack(videoId, prefs.targetLanguage);
    if (cached && !manualTitle) {
      activeTrack = cached;
      isLoading = false;
      renderOverlay();
      return;
    }

    isLoading = true;
    loadingLabel = `Fetching synced lyrics for "${trackName}"...`;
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

      if (!lrcRes?.ok || (!lrcRes.match?.syncedLyrics && !lrcRes.match?.plainLyrics)) {
        isLoading = false;
        errorMsg =
          'No lyrics found on LRCLIB for this video. Open the LyricLens popup to start Live Tab Audio listening.';
        renderOverlay();
        return;
      }

      currentRawLrc = (lrcRes.match.syncedLyrics || lrcRes.match.plainLyrics) as string;
      const parsedLines = lrcRes.match.syncedLyrics
        ? parseLrc(lrcRes.match.syncedLyrics as string)
        : parsePlainLyricsToTimedLines(
            lrcRes.match.plainLyrics as string,
            lrcRes.match.duration || videoDuration || 180
          );
      loadingLabel = `Annotating ${parsedLines.length} lines with gemini-4-hydrogen...`;
      renderOverlay();

      const batchRes = await chrome.runtime.sendMessage({
        type: 'LYRICLENS_ANNOTATE_BATCH',
        lines: parsedLines,
        targetLanguage: prefs.targetLanguage,
        trackTitle: lrcRes.match.trackName || trackName,
        artist: lrcRes.match.artistName || artistName,
      });

      if (!batchRes?.ok || !batchRes.data) {
        throw new Error(batchRes?.error || 'Gemini batch annotation failed.');
      }

      const track: AnnotatedTrack = {
        cacheKey: buildCacheKey(videoId, prefs.targetLanguage),
        videoId,
        title: lrcRes.match.trackName || trackName,
        artist: lrcRes.match.artistName || artistName,
        source: 'lrc',
        detectedLanguage: batchRes.data.detectedLanguage,
        pronunciationSystem: batchRes.data.pronunciationSystem,
        targetLanguage: prefs.targetLanguage,
        cachedAt: Date.now(),
        lines: batchRes.data.lines.map(
          (l: { startTimeMs: number; original: string; pronunciation: string; translation: string }, i: number) => ({
            id: `${videoId}-${i}-${l.startTimeMs}`,
            ...l,
            isFinal: true,
          })
        ),
      };

      await saveCachedExtensionTrack(track);
      activeTrack = track;
      isLoading = false;
      renderOverlay();
    } catch (err) {
      isLoading = false;
      errorMsg = err instanceof Error ? err.message : String(err);
      renderOverlay();
    }
  }

  async function mountOverlay(): Promise<void> {
    prefs = await getExtensionOverlayPrefs();
    activeVideoEl = findPrimaryVideoElement();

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
          renderOverlay();
        },
        onTargetLanguageChange: (lang) => {
          prefs = { ...prefs, targetLanguage: lang };
          void saveExtensionOverlayPrefs({ targetLanguage: lang });
          if (mode === 'lrc' && currentRawLrc) {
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
        onClose: () => {
          overlayVisible = false;
          overlay?.setVisible(false);
        },
      },
      { positionMode: 'fixed' }
    );

    renderOverlay();
    startPlaybackSyncLoop();
  }

  function handleSpaNavigation(): void {
    if (window.location.href === currentUrl) return;
    currentUrl = window.location.href;
    // Reset overlay cleanly when switching YouTube videos
    activeTrack = null;
    liveLines = [];
    interimText = '';
    currentRawLrc = '';
    errorMsg = null;
    prefs = { ...prefs, offsetMs: 0 };
    activeVideoEl = findPrimaryVideoElement();
    renderOverlay();

    if (window.location.pathname === '/watch' && overlayVisible) {
      window.setTimeout(() => {
        void runModeAPipeline();
      }, 900);
    }
  }

  // Handle YouTube SPA route changes via yt-navigate-finish + URL polling fallback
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
        void runModeAPipeline(message.title, message.artist);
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
        if (message.detectedLanguage) {
          activeTrack = {
            cacheKey: 'live-tab',
            videoId: getCanonicalVideoId(),
            title: extractPageVideoTitle(),
            artist: 'Live Tab Capture',
            source: 'live',
            detectedLanguage: message.detectedLanguage,
            pronunciationSystem: message.pronunciationSystem || 'Auto',
            targetLanguage: prefs.targetLanguage,
            lines: liveLines,
            cachedAt: Date.now(),
          };
        }
        renderOverlay();
        return false;
      }

      default:
        return false;
    }
  });

  void mountOverlay();
}
