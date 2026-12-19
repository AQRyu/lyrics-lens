import { ShadowLyricsOverlay } from '../src/shared/shadowOverlayRenderer.ts';
import {
  buildCacheKey,
  cleanVideoTitle,
  parseLrc,
  parsePlainLyricsToTimedLines,
} from '../src/shared/lrcParser.ts';
import {
  buildInstantPronunciationMap,
  ensureReliablePronunciation,
  isChineseLyrics,
} from '../src/shared/localPronunciation.ts';
import { isStaleNonNativeCachedTrack } from '../src/shared/lrcMatcher.ts';
import {
  DEFAULT_OVERLAY_PREFS,
  type AnnotatedLine,
  type AnnotatedTrack,
  type LiveSessionStatus,
  type LrclibTrack,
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

  /**
   * Reads the visible YouTube video description snippet directly from the page DOM
   * so native CJK/Kana/Hangul titles (e.g. "我借人间二两墨 - L (桃籽), 周林枫") are extracted
   * at zero API cost before querying LRCLIB.
   */
  function extractPageDescriptionText(): string {
    const parts: string[] = [];
    const selectors = [
      '#description-inline-expander',
      'ytd-text-inline-expander#description-inline-expander',
      '#snippet-text',
      '#attributed-snippet-text',
      'ytd-watch-metadata #description',
      '#meta-contents #description',
    ];
    for (const sel of selectors) {
      const el = document.querySelector<HTMLElement>(sel);
      const txt = el?.innerText?.trim() || el?.textContent?.trim();
      if (txt) {
        parts.push(txt.slice(0, 800));
        break;
      }
    }
    const metaDesc = document
      .querySelector<HTMLMetaElement>('meta[name="description"]')
      ?.content?.trim();
    if (metaDesc) parts.push(metaDesc);
    return parts.join('\n').trim();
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

  function getActiveVideoDurationSec(): number | undefined {
    if (activeVideoEl && Number.isFinite(activeVideoEl.duration) && activeVideoEl.duration > 5) {
      return Math.round(activeVideoEl.duration);
    }
    // Fallback: read YouTube player duration label (e.g. "2:55") if <video> metadata is still hydrating
    const durLabel = document.querySelector<HTMLElement>('.ytp-time-duration')?.textContent?.trim();
    if (durLabel) {
      const nums = durLabel.split(':').map((n) => parseInt(n, 10));
      if (nums.every((n) => Number.isFinite(n))) {
        if (nums.length === 2) return nums[0] * 60 + nums[1];
        if (nums.length === 3) return nums[0] * 3600 + nums[1] * 60 + nums[2];
      }
    }
    return undefined;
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
      candidates,
      searchQueryHint: activeTrack?.title || cleanVideoTitle(pageTitle).title || pageTitle,
      noNativeMatchReason: mode === 'lrc' ? noNativeMatchReason : undefined,
      emptyPrompt:
        mode === 'lrc' && !activeTrack && !noNativeMatchReason && pageTitle
          ? `No saved lyrics yet for "${pageTitle}".`
          : undefined,
      emptyActionLabel:
        mode === 'lrc' && !activeTrack && !noNativeMatchReason
          ? 'Load & Save Lyrics for This Song'
          : undefined,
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

    // Immediately display native lyrics + instant tone-marked Pinyin (<1ms) while Gemini translates
    const instantPron = buildInstantPronunciationMap(parsedLines);
    const chineseTrack = isChineseLyrics(parsedLines);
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

    const track: AnnotatedTrack = {
      cacheKey: buildCacheKey(videoId, prefs.targetLanguage),
      videoId,
      title: match.trackName,
      artist: match.artistName,
      source: 'lrc',
      detectedLanguage: chineseTrack
        ? 'Mandarin Chinese'
        : batchRes.data.detectedLanguage || instantPron.detectedLanguage,
      pronunciationSystem: chineseTrack
        ? 'Tone-marked Pinyin'
        : batchRes.data.pronunciationSystem || instantPron.pronunciationSystem,
      targetLanguage: prefs.targetLanguage,
      usedModel: batchRes.data.usedModel,
      offsetMs: prefs.offsetMs,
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
            instantPron.byIndex[i]
          ),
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
  }

  async function restoreSavedSongIfPresent(videoId: string): Promise<'restored' | 'stale' | 'miss'> {
    const cached = await getCachedExtensionTrack(videoId, prefs.targetLanguage);
    if (!cached) return 'miss';

    const pageTitle = extractPageVideoTitle();
    const descText = extractPageDescriptionText();

    // Auto-repair stale translated fan-sub caches on subtitled uploads (e.g. Vietnamese text cached for a [Vietsub + Pinyin] Chinese video)
    if (isStaleNonNativeCachedTrack(cached, pageTitle, descText)) {
      return 'stale';
    }

    activeTrack = cached;
    wasFromCache = true;
    noNativeMatchReason = undefined;
    currentRawLinesCount = cached.lines.length;
    isLoading = false;
    loadingLabel = '';
    errorMsg = null;
    prefs = { ...prefs, offsetMs: cached.offsetMs ?? 0 };
    renderOverlay();
    return 'restored';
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
    currentCanonicalVideoId = videoId;
    const rawTitle = manualTitle || extractPageVideoTitle();
    const descriptionText = manualTitle ? '' : extractPageDescriptionText();
    const parsedTitle = cleanVideoTitle(rawTitle);
    const trackName = parsedTitle.title || rawTitle;
    const artistName = manualArtist || parsedTitle.artist;

    // 1. Check per-song chrome.storage.local cache first (0 API calls on replay!)
    if (!manualTitle && !options?.forceFetch) {
      const status = await restoreSavedSongIfPresent(videoId);
      if (status === 'restored' || mySeq !== pipelineSeq) return;
    }

    wasFromCache = false;
    isLoading = true;
    loadingLabel = `Finding native synced lyrics for "${trackName}"...`;
    renderOverlay();

    try {
      const videoDuration = getActiveVideoDurationSec();

      const lrcRes = await chrome.runtime.sendMessage({
        type: 'LYRICLENS_LOOKUP_LRC',
        trackName,
        artistName,
        duration: videoDuration,
        query: parsedTitle.query,
        rawTitle,
        descriptionText,
      });

      if (mySeq !== pipelineSeq) return;

      candidates = Array.isArray(lrcRes?.candidates) ? (lrcRes.candidates as LrclibTrack[]) : [];

      if (!lrcRes?.ok || (!lrcRes.match?.syncedLyrics && !lrcRes.match?.plainLyrics)) {
        isLoading = false;
        loadingLabel = '';
        activeTrack = null;
        noNativeMatchReason =
          (lrcRes?.noNativeSyncedReason as string | undefined) ||
          'No native-language synced LRC found on LRCLIB for this video. Start Live Audio Listening or search manually.';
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
      errorMsg = err instanceof Error ? err.message : String(err);
      renderOverlay();
    }
  }

  async function handleSongTransition(isInitialMount = false): Promise<void> {
    const nextVideoId = getCanonicalVideoId();
    if (!isInitialMount && nextVideoId === currentCanonicalVideoId) {
      return;
    }

    currentCanonicalVideoId = nextVideoId;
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
    prefs = { ...prefs, offsetMs: 0 };
    activeVideoEl = findPrimaryVideoElement();
    renderOverlay();

    if (
      window.location.pathname !== '/watch' &&
      !window.location.hostname.includes('music.youtube')
    ) {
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
        onStartLiveMode: () => {
          void chrome.runtime
            .sendMessage({
              type: 'LYRICLENS_START_LIVE',
              targetLanguage: prefs.targetLanguage,
            })
            .then((res) => {
              if (!res?.ok && res?.error) {
                errorMsg = String(res.error);
                renderOverlay();
              }
            })
            .catch((err) => {
              errorMsg = err instanceof Error ? err.message : 'Unable to start live audio capture.';
              renderOverlay();
            });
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
    void handleSongTransition(false);
  }

  window.addEventListener('yt-navigate-finish', handleSpaNavigation);
  window.addEventListener('popstate', handleSpaNavigation);
  window.setInterval(handleSpaNavigation, 800);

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

  void mountOverlay();
}
