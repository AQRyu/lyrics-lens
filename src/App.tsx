import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AudioLines, Square } from 'lucide-react';
import {
  type AnnotatedLine,
  type AnnotatedTrack,
  type LiveDebugLogEntry,
  type LiveSessionState,
  type LrcLine,
  type LrclibTrack,
  type LyricsProvider,
  type OverlayPreferences,
  type PipelineMode,
  type SampleTrack,
} from './shared/types.ts';
import { SAMPLE_TRACKS } from './shared/sampleTracks.ts';
import { synthesizeSampleTrackWavUrl } from './shared/audioSynth.ts';
import {
  buildCacheKey,
  cleanVideoTitle,
  extractYouTubePlaylistId,
  parseLrc,
  parsePlainLyricsToTimedLines,
} from './shared/lrcParser.ts';
import {
  buildInstantPronunciationMap,
  detectLyricsLanguageProfile,
  ensureReliablePronunciation,
  isCantoneseLanguageHint,
  isSameLanguageTrack,
} from './shared/localPronunciation.ts';
import { isStaleNonNativeCachedTrack } from './shared/lrcMatcher.ts';
import {
  annotateLyricsBatchStream,
  annotateSingleLiveLine,
  fetchYouTubeOembed,
  lookupLrclibTrack,
  lookupWordBreakdown,
  searchLrclib,
  transcribeYouTubeVideoStream,
} from './services/apiClient.ts';
import { buildBackupFilename } from './shared/backupStore.ts';
import {
  clearAllCachedTracks,
  deleteCachedTrack,
  exportLocalBackup,
  getCachedTrack,
  getSongDisplayLayers,
  importLocalBackup,
  listCachedTracks,
  loadOverlayPreferences,
  saveCachedTrack,
  saveOverlayPreferences,
  saveSongDisplayLayers,
  updateCachedTrackOffset,
} from './services/cacheStore.ts';
import { LiveAudioBridge, type LiveAudioInputSource } from './services/liveAudioBridge.ts';
import { MediaStage, type ActiveYouTubeVideo } from './components/MediaStage.tsx';
import type { YouTubePlayerHandle } from './components/YouTubeEmbedPlayer.tsx';
import { StudioInspector } from './components/StudioInspector.tsx';
import { TranscriptCacheView } from './components/TranscriptCacheView.tsx';
import { ExtensionGuideView } from './components/ExtensionGuideView.tsx';

type ActiveTab = 'studio' | 'transcript' | 'extension';

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('studio');
  const [mode, setMode] = useState<PipelineMode>('lrc');

  // Media playback state
  const [activeSample, setActiveSample] = useState<SampleTrack | null>(null);
  const [activeYouTube, setActiveYouTube] = useState<ActiveYouTubeVideo | null>(null);
  const [youtubeUrlInput, setYoutubeUrlInput] = useState('');
  const [isLoadingYouTube, setIsLoadingYouTube] = useState(false);
  const [uploadedMedia, setUploadedMedia] = useState<{
    url: string;
    name: string;
    isVideo: boolean;
  } | null>(null);
  const [sampleAudioUrl, setSampleAudioUrl] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTimeMs, setCurrentTimeMs] = useState(0);
  const [durationMs, setDurationMs] = useState(172000);
  const [isMuted, setIsMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);

  // Overlay preferences & visibility
  const [prefs, setPrefs] = useState<OverlayPreferences>(() => loadOverlayPreferences());
  const [overlayVisible, setOverlayVisible] = useState(true);

  // Mode A: Synced LRC & Batch Annotation
  const [titleInput, setTitleInput] = useState('');
  const [artistInput, setArtistInput] = useState('');
  const [isSearchingLrc, setIsSearchingLrc] = useState(false);
  const [isAnnotating, setIsAnnotating] = useState(false);
  const [loadingLabel, setLoadingLabel] = useState<string>('');
  const [lrcResults, setLrcResults] = useState<LrclibTrack[]>([]);
  const [activeTrack, setActiveTrack] = useState<AnnotatedTrack | null>(null);
  const [wasFromCache, setWasFromCache] = useState(false);
  const [currentParsedLines, setCurrentParsedLines] = useState<LrcLine[]>([]);
  const [currentVideoId, setCurrentVideoId] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [noNativeMatchReason, setNoNativeMatchReason] = useState<string | undefined>(undefined);
  const [cachedTracks, setCachedTracks] = useState<AnnotatedTrack[]>(() => listCachedTracks());

  // Mode B: Live Audio Transcription (default to direct browser tab/player audio, not mic)
  const [liveSource, setLiveSource] = useState<LiveAudioInputSource>('tab-audio');
  const [liveLines, setLiveLines] = useState<AnnotatedLine[]>([]);
  const [liveMeta, setLiveMeta] = useState<{
    detectedLanguage: string;
    pronunciationSystem: string;
  }>({ detectedLanguage: 'Auto-detect', pronunciationSystem: 'Auto' });
  const [audioLevel, setAudioLevel] = useState(0);
  const [liveState, setLiveState] = useState<LiveSessionState>({
    status: 'idle',
    interimText: '',
    sessionStartedAt: null,
    reconnectCount: 0,
  });

  // Under-the-hood live logs (opt-in via Logs toggle)
  const [debugLogs, setDebugLogs] = useState<LiveDebugLogEntry[]>([]);

  const pushDebugLog = useCallback((entry: LiveDebugLogEntry) => {
    setDebugLogs((prev) => {
      const next = [...prev, entry];
      return next.length > 120 ? next.slice(next.length - 120) : next;
    });
  }, []);

  const clearDebugLogs = useCallback(() => {
    setDebugLogs([]);
  }, []);

  // Toast feedback
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const ytPlayerRef = useRef<YouTubePlayerHandle | null>(null);
  const liveBridgeRef = useRef<LiveAudioBridge | null>(null);
  const annotationAbortRef = useRef<AbortController | null>(null);
  const annotationSeqRef = useRef(0);
  const currentTimeMsRef = useRef(0);
  const isPlayingRef = useRef(false);

  useEffect(() => {
    currentTimeMsRef.current = currentTimeMs;
  }, [currentTimeMs]);

  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  const resolveDisplayLayersForSong = useCallback(
    (videoId: string, cached?: AnnotatedTrack | null) => {
      const saved = getSongDisplayLayers(videoId) ?? cached?.displayLayers;
      if (saved) return saved;
      const globalPrefs = loadOverlayPreferences();
      return {
        showOriginal: globalPrefs.showOriginal,
        showPronunciation: globalPrefs.showPronunciation,
        showTranslation: globalPrefs.showTranslation,
      };
    },
    []
  );

  const getActiveMediaElement = useCallback((): HTMLMediaElement | null => {
    if (activeYouTube) return null;
    return uploadedMedia?.isVideo ? videoRef.current : audioRef.current;
  }, [activeYouTube, uploadedMedia]);

  // Synthesize playable studio WAV backing track whenever activeSample changes
  useEffect(() => {
    if (!activeSample || uploadedMedia || activeYouTube) {
      setSampleAudioUrl(null);
      return;
    }
    const url = synthesizeSampleTrackWavUrl(activeSample);
    setSampleAudioUrl(url);
    setDurationMs(activeSample.durationSec * 1000);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [activeSample, uploadedMedia, activeYouTube]);

  // High-frequency requestAnimationFrame clock for buttery-smooth karaoke line sync while playing local/sample audio
  useEffect(() => {
    if (!isPlaying || activeYouTube) return;
    let rafId = 0;
    const tick = () => {
      const el = getActiveMediaElement();
      if (el && !el.paused) {
        setCurrentTimeMs(el.currentTime * 1000);
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [isPlaying, activeYouTube, getActiveMediaElement]);

  // Initialize LiveAudioBridge once
  useEffect(() => {
    const bridge = new LiveAudioBridge({
      onStatusChange: (status, err, reconnectCount = 0) => {
        setLiveState((prev) => ({
          ...prev,
          status,
          error: err,
          reconnectCount,
          sessionStartedAt:
            status === 'listening' && !prev.sessionStartedAt
              ? Date.now()
              : status === 'idle'
                ? null
                : prev.sessionStartedAt,
        }));
        if (err) setErrorMessage(err);
      },
      onInterimText: (text) => {
        setLiveState((prev) => ({ ...prev, interimText: text }));
      },
      onFinalizedLine: (line, meta) => {
        setLiveLines((prev) => {
          const existingIdx = prev.findIndex((l) => l.id === line.id);
          const next =
            existingIdx >= 0
              ? prev.map((item, idx) => (idx === existingIdx ? line : item))
              : [...prev, line];
          return next.sort((a, b) => a.startTimeMs - b.startTimeMs);
        });
        if (meta) {
          setLiveMeta(meta);
        }
      },
      onAudioLevel: (rms) => setAudioLevel(rms),
      onDebugLog: pushDebugLog,
    });
    liveBridgeRef.current = bridge;
    return () => {
      bridge.stop();
      liveBridgeRef.current = null;
    };
  }, [pushDebugLog]);

  // Run batch annotation on parsed LrcLine[] via SSE stream (immediate raw lyrics + localStorage caching + AbortController)
  const runBatchAnnotation = useCallback(
    async (params: {
      videoId: string;
      title: string;
      artist: string;
      lines: LrcLine[];
      targetLanguage: string;
      model?: string;
      forceRefresh?: boolean;
      lrclibId?: number;
      provider?: LyricsProvider;
      durationSec?: number;
      isTimingEstimated?: boolean;
    }) => {
      if (params.lines.length === 0) {
        setErrorMessage('No lyric lines found to annotate.');
        return;
      }

      // Abort any superseded annotation stream
      annotationAbortRef.current?.abort();
      const controller = new AbortController();
      annotationAbortRef.current = controller;
      const mySeq = ++annotationSeqRef.current;
      const requestedModel = params.model || prefs.modelPreference || 'auto';

      setCurrentParsedLines(params.lines);
      setErrorMessage(null);
      setNoNativeMatchReason(undefined);

      if (!params.forceRefresh) {
        const cached = getCachedTrack(params.videoId, params.targetLanguage);
        if (cached && !isStaleNonNativeCachedTrack(cached, params.title)) {
          setActiveTrack(cached);
          setWasFromCache(true);
          setIsAnnotating(false);
          setLoadingLabel('');
          const layers = resolveDisplayLayersForSong(params.videoId, cached);
          setPrefs((prev) => ({
            ...prev,
            offsetMs: cached.offsetMs ?? 0,
            ...layers,
          }));
          return;
        }
      }

      // Zero-API same-language fast path (e.g., Vietnamese song when targetLanguage is Vietnamese, or English -> English)
      const sameLangCheck = isSameLanguageTrack(params.lines, params.targetLanguage, {
        title: params.title,
        artist: params.artist,
      });
      if (sameLangCheck.isSame) {
        const directTrack: AnnotatedTrack = {
          cacheKey: buildCacheKey(params.videoId, params.targetLanguage),
          videoId: params.videoId,
          title: params.title,
          artist: params.artist,
          source: 'lrc',
          detectedLanguage: sameLangCheck.languageLabel,
          pronunciationSystem: 'None',
          targetLanguage: params.targetLanguage,
          offsetMs: prefs.offsetMs,
          displayLayers: getSongDisplayLayers(params.videoId) ?? {
            showOriginal: prefs.showOriginal,
            showPronunciation: prefs.showPronunciation,
            showTranslation: prefs.showTranslation,
          },
          lrclibId: params.lrclibId,
          provider: params.provider || 'lrclib',
          durationSec: params.durationSec,
          isTimingEstimated: params.isTimingEstimated,
          cachedAt: Date.now(),
          lines: params.lines.map((line, idx) => ({
            id: `${params.videoId}-direct-${idx}-${line.startTimeMs}`,
            startTimeMs: line.startTimeMs,
            original: line.original,
            pronunciation: '',
            translation: '',
            isFinal: true,
          })),
        };
        saveCachedTrack(directTrack);
        setActiveTrack(directTrack);
        setCachedTracks(listCachedTracks());
        setWasFromCache(false);
        setIsAnnotating(false);
        setLoadingLabel('');
        pushDebugLog({
          id: `direct-lang-${Date.now()}`,
          ts: Date.now(),
          stage: 'lrc',
          level: 'success',
          message: `Same-language ${sameLangCheck.languageLabel} track — loaded directly (0 AI calls)`,
        });
        return;
      }

      // Immediately show raw timestamped lyrics + instant local pronunciation (<1ms for Mandarin/Korean/Japanese Kana)
      const uniqueCount = new Set(params.lines.map((l) => l.original.trim()).filter(Boolean)).size;
      const instantPron = buildInstantPronunciationMap(params.lines, {
        title: params.title,
        artist: params.artist,
      });
      const langProfile = detectLyricsLanguageProfile(params.lines, {
        title: params.title,
        artist: params.artist,
      });
      setActiveTrack({
        cacheKey: buildCacheKey(params.videoId, params.targetLanguage),
        videoId: params.videoId,
        title: params.title,
        artist: params.artist,
        source: 'lrc',
        detectedLanguage: instantPron.detectedLanguage,
        pronunciationSystem: instantPron.pronunciationSystem,
        targetLanguage: params.targetLanguage,
        lrclibId: params.lrclibId,
        provider: params.provider || 'lrclib',
        durationSec: params.durationSec,
        isTimingEstimated: params.isTimingEstimated,
        cachedAt: Date.now(),
        lines: params.lines.map((line, idx) => ({
          id: `${params.videoId}-raw-${idx}`,
          startTimeMs: line.startTimeMs,
          original: line.original,
          pronunciation: instantPron.byIndex[idx] ?? '',
          translation: '',
          isFinal: true,
        })),
      });

      setIsAnnotating(true);
      setWasFromCache(false);
      setLoadingLabel(
        `Translating ${uniqueCount} unique lines into ${params.targetLanguage}...`
      );

      try {
        const response = await annotateLyricsBatchStream({
          lines: params.lines,
          targetLanguage: params.targetLanguage,
          trackTitle: params.title,
          artist: params.artist,
          model: requestedModel,
          signal: controller.signal,
          onProgress: (info) => {
            if (mySeq !== annotationSeqRef.current) return;
            const secLabel = typeof info.elapsedSec === 'number' && info.elapsedSec > 0 ? ` (${info.elapsedSec}s)` : '';
            const modelTag = info.model || 'Gemini';
            const verb = info.stage === 'failover' ? 'Failing over to' : 'Translating with';
            setLoadingLabel(
              `${verb} ${modelTag} (${info.uniqueLines ?? uniqueCount} unique lines → ${params.targetLanguage})${secLabel}...`
            );
          },
        });

        if (mySeq !== annotationSeqRef.current) return;

        const isCantonese =
          langProfile === 'zh-cantonese' ||
          isCantoneseLanguageHint(
            response.detectedLanguage,
            response.pronunciationSystem,
            params.title,
            params.artist
          );
        const isMandarin = !isCantonese && langProfile === 'zh-mandarin';

        const annotatedTrack: AnnotatedTrack = {
          cacheKey: buildCacheKey(params.videoId, params.targetLanguage),
          videoId: params.videoId,
          title: params.title,
          artist: params.artist,
          source: 'lrc',
          detectedLanguage: isMandarin
            ? 'Mandarin Chinese'
            : response.detectedLanguage || instantPron.detectedLanguage,
          pronunciationSystem: isMandarin
            ? 'Tone-marked Pinyin'
            : response.pronunciationSystem || instantPron.pronunciationSystem,
          targetLanguage: params.targetLanguage,
          usedModel: response.usedModel,
          offsetMs: prefs.offsetMs,
          displayLayers: getSongDisplayLayers(params.videoId) ?? {
            showOriginal: prefs.showOriginal,
            showPronunciation: prefs.showPronunciation,
            showTranslation: prefs.showTranslation,
          },
          lrclibId: params.lrclibId,
          provider: params.provider || 'lrclib',
          durationSec: params.durationSec,
          isTimingEstimated: params.isTimingEstimated,
          cachedAt: Date.now(),
          lines: response.lines.map((line, index) => ({
            id: `${params.videoId}-${index}-${line.startTimeMs}`,
            startTimeMs: line.startTimeMs,
            original: line.original,
            pronunciation: ensureReliablePronunciation(
              line.original,
              line.pronunciation,
              isCantonese ? undefined : instantPron.byIndex[index],
              {
                detectedLanguage: response.detectedLanguage,
                pronunciationSystem: response.pronunciationSystem,
                title: params.title,
                artist: params.artist,
              }
            ),
            translation: line.translation,
            isFinal: true,
          })),
        };

        saveCachedTrack(annotatedTrack);
        setActiveTrack(annotatedTrack);
        setCachedTracks(listCachedTracks());
      } catch (err) {
        if (controller.signal.aborted || mySeq !== annotationSeqRef.current) {
          return;
        }
        const message =
          err instanceof Error ? err.message : 'Batch annotation failed. Check your Gemini secret.';
        setErrorMessage(message);
      } finally {
        if (mySeq === annotationSeqRef.current) {
          setIsAnnotating(false);
          setLoadingLabel('');
        }
      }
    },
    [
      prefs.modelPreference,
      prefs.offsetMs,
      prefs.showOriginal,
      prefs.showPronunciation,
      prefs.showTranslation,
      resolveDisplayLayersForSong,
    ]
  );

  // Helper to process a matched LRCLIB record (synced LRC or plain lyrics fallback)
  const applyLrclibMatch = useCallback(
    async (
      track: LrclibTrack,
      cacheVideoId: string,
      targetLanguage: string,
      resolvedNote?: string,
      options?: { forceRefresh?: boolean }
    ) => {
      if (options?.forceRefresh) {
        setPrefs((prev) => {
          const next = { ...prev, offsetMs: 0 };
          saveOverlayPreferences(next);
          return next;
        });
      }

      const providerLabel =
        track.provider === 'kugou'
          ? 'Kugou'
          : track.provider === 'netease'
            ? 'NetEase'
            : 'LRCLIB';

      if (track.syncedLyrics) {
        const parsed = parseLrc(track.syncedLyrics);
        await runBatchAnnotation({
          videoId: cacheVideoId,
          title: track.trackName,
          artist: track.artistName,
          lines: parsed,
          targetLanguage,
          forceRefresh: options?.forceRefresh,
          lrclibId: track.id,
          provider: track.provider || 'lrclib',
          durationSec: track.duration,
          isTimingEstimated: false,
        });
        if (resolvedNote) notify(resolvedNote);
        return;
      }

      if (track.plainLyrics) {
        const estDurationSec = track.duration || Math.round(durationMs / 1000) || 180;
        const timed = parsePlainLyricsToTimedLines(track.plainLyrics, estDurationSec);
        if (track.duration) setDurationMs(track.duration * 1000);
        await runBatchAnnotation({
          videoId: cacheVideoId,
          title: track.trackName,
          artist: track.artistName,
          lines: timed,
          targetLanguage,
          forceRefresh: options?.forceRefresh,
          lrclibId: track.id,
          provider: track.provider || 'lrclib',
          durationSec: track.duration,
          isTimingEstimated: true,
        });
        notify(
          resolvedNote
            ? `${resolvedNote} · Using estimated line timing (${providerLabel} has plain lyrics only)`
            : `Loaded plain lyrics from ${providerLabel} with estimated pacing — use Tap Sync or hover a line and click Sync here`
        );
        return;
      }

      setErrorMessage(`This ${providerLabel} entry has no lyrics text. Try another result or Live Audio.`);
    },
    [durationMs, notify, runBatchAnnotation]
  );

  // Stage 3 Automatic Fallback: Direct Gemini multimodal YouTube video transcription + pronunciation + translation
  const runYouTubeAiTranscription = useCallback(
    async (params: {
      videoId: string;
      title: string;
      authorName?: string;
      targetLanguage: string;
      reason?: string;
      model?: string;
    }) => {
      annotationAbortRef.current?.abort();
      const controller = new AbortController();
      annotationAbortRef.current = controller;
      const mySeq = ++annotationSeqRef.current;
      const canonicalId = `yt:${params.videoId}`;
      const requestedModel = params.model || prefs.modelPreference || 'auto';

      setMode('lrc');
      setErrorMessage(null);
      setNoNativeMatchReason(undefined);
      setActiveTrack(null);
      setWasFromCache(false);
      setIsAnnotating(true);
      setLoadingLabel(
        params.reason
          ? 'Custom cover/mashup detected — transcribing YouTube video with Gemini...'
          : 'No database LRC found — transcribing YouTube video with Gemini...'
      );

      pushDebugLog({
        id: `yt-ai-start-${Date.now()}`,
        ts: Date.now(),
        stage: 'gemini',
        level: 'info',
        message: `Starting automatic Gemini multimodal transcription for yt:${params.videoId}`,
        detail: params.reason || `Target: ${params.targetLanguage}`,
      });

      try {
        const response = await transcribeYouTubeVideoStream({
          videoId: params.videoId,
          targetLanguage: params.targetLanguage,
          trackTitle: params.title,
          model: requestedModel,
          signal: controller.signal,
          onProgress: (info) => {
            if (mySeq !== annotationSeqRef.current) return;
            const secLabel =
              typeof info.elapsedSec === 'number' && info.elapsedSec > 0
                ? ` (${info.elapsedSec}s)`
                : '';
            const modelTag = info.model || 'gemini-helium';
            const verb = info.stage === 'failover' ? 'Failing over to' : 'Transcribing video with';
            setLoadingLabel(
              `${verb} ${modelTag} → ${params.targetLanguage}${secLabel}...`
            );
          },
        });

        if (mySeq !== annotationSeqRef.current) return;

        if (response.durationSec && response.durationSec > 0) {
          setDurationMs(response.durationSec * 1000);
        }

        const annotatedLines: AnnotatedLine[] = response.lines.map((line, index) => ({
          id: `${canonicalId}-ytai-${index}-${line.startTimeMs}`,
          startTimeMs: line.startTimeMs,
          original: line.original,
          pronunciation: line.pronunciation,
          translation: line.translation,
          isFinal: true,
        }));

        const track: AnnotatedTrack = {
          cacheKey: buildCacheKey(canonicalId, params.targetLanguage),
          videoId: canonicalId,
          title: params.title || `YouTube Video (${params.videoId})`,
          artist: params.authorName || 'YouTube AI Transcription',
          source: 'lrc',
          provider: 'youtube-ai',
          detectedLanguage: response.detectedLanguage,
          pronunciationSystem: response.pronunciationSystem,
          targetLanguage: params.targetLanguage,
          usedModel: response.usedModel,
          offsetMs: 0,
          displayLayers: getSongDisplayLayers(canonicalId) ?? {
            showOriginal: prefs.showOriginal,
            showPronunciation: prefs.showPronunciation,
            showTranslation: prefs.showTranslation,
          },
          durationSec: response.durationSec,
          isTimingEstimated: false,
          isInstrumental: response.isInstrumental,
          cachedAt: Date.now(),
          lines: annotatedLines,
        };

        saveCachedTrack(track);
        setActiveTrack(track);
        setCurrentParsedLines(
          annotatedLines.map((l) => ({ startTimeMs: l.startTimeMs, original: l.original }))
        );
        setCachedTracks(listCachedTracks());
        setPrefs((prev) => ({ ...prev, offsetMs: 0 }));

        pushDebugLog({
          id: `yt-ai-done-${Date.now()}`,
          ts: Date.now(),
          stage: 'gemini',
          level: 'success',
          message: response.isInstrumental
            ? 'Detected instrumental track (no singing vocals) — cached'
            : `AI transcribed ${annotatedLines.length} synced lines (${response.detectedLanguage})`,
          detail: response.usedModel || 'gemini-helium',
        });

        notify(
          response.isInstrumental
            ? 'Instrumental track detected (no vocals) — saved to cache'
            : `AI transcribed ${annotatedLines.length} synced lines (${response.detectedLanguage}) & saved to cache`
        );
      } catch (err) {
        if (controller.signal.aborted || mySeq !== annotationSeqRef.current) {
          return;
        }
        const msg =
          err instanceof Error ? err.message : 'AI YouTube video transcription failed.';
        setErrorMessage(msg);
        pushDebugLog({
          id: `yt-ai-err-${Date.now()}`,
          ts: Date.now(),
          stage: 'gemini',
          level: 'error',
          message: msg,
        });
      } finally {
        if (mySeq === annotationSeqRef.current) {
          setIsAnnotating(false);
          setLoadingLabel('');
        }
      }
    },
    [
      prefs.modelPreference,
      prefs.showOriginal,
      prefs.showPronunciation,
      prefs.showTranslation,
      pushDebugLog,
      notify,
    ]
  );

  // Fetch & annotate a specific YouTube song by videoId + title (checks per-song cache first)
  const fetchLyricsForYouTubeSong = useCallback(
    async (
      videoId: string,
      title: string,
      targetLang: string,
      options?: { forceFetch?: boolean }
    ) => {
      const canonicalId = `yt:${videoId}`;

      if (!options?.forceFetch) {
        const cached = getCachedTrack(canonicalId, targetLang);
        if (cached && !isStaleNonNativeCachedTrack(cached, title)) {
          setActiveTrack(cached);
          setWasFromCache(true);
          setErrorMessage(null);
          setNoNativeMatchReason(undefined);
          setCurrentParsedLines(
            cached.lines.map((l) => ({ startTimeMs: l.startTimeMs, original: l.original }))
          );
          const layers = resolveDisplayLayersForSong(canonicalId, cached);
          setPrefs((prev) => ({
            ...prev,
            offsetMs: cached.offsetMs ?? 0,
            ...layers,
          }));
          notify(
            cached.isInstrumental
              ? `Restored Instrumental status for "${cached.title}" (0 API calls)`
              : `Restored saved lyrics for "${cached.title}" (0 API calls)`
          );
          return;
        }
      }

      setIsSearchingLrc(true);
      setErrorMessage(null);
      setNoNativeMatchReason(undefined);
      setLrcResults([]);
      setLoadingLabel('Resolving native song title & matching duration...');

      try {
        let resolvedTitle = title;
        let resolvedAuthor = activeYouTube?.authorName || '';
        if (!resolvedTitle) {
          try {
            const meta = await fetchYouTubeOembed(videoId);
            resolvedTitle = meta.title;
            resolvedAuthor = meta.authorName;
            setTitleInput(meta.title);
            setActiveYouTube((prev) =>
              prev && prev.videoId === videoId
                ? { ...prev, title: meta.title, authorName: meta.authorName }
                : prev
            );
          } catch {
            // Continue with available title
          }
        }

        const cleaned = cleanVideoTitle(resolvedTitle || videoId);
        const {
          match,
          candidates,
          resolvedMeta,
          noNativeSyncedReason,
          recommendAiVideo,
          customArrangementReason,
          trace,
        } = await lookupLrclibTrack({
          trackName: cleaned.title || resolvedTitle || videoId,
          artistName: cleaned.artist || undefined,
          query: cleaned.query,
          rawTitle: resolvedTitle || videoId,
          videoId,
          lrclibOnly: prefs.lrclibOnly ?? true,
        });

        if (Array.isArray(trace)) {
          for (const msg of trace) {
            pushDebugLog({
              id: `lrc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              ts: Date.now(),
              stage: 'lrc',
              level: msg.includes('failed') ? 'warn' : 'info',
              message: msg,
            });
          }
        }

        setLrcResults(candidates);

        if (match) {
          pushDebugLog({
            id: `lrc-hit-${Date.now()}`,
            ts: Date.now(),
            stage: 'lrc',
            level: 'success',
            message: `Matched ${match.provider || 'lrclib'}: "${match.trackName}" — ${match.artistName} (${match.syncedLyrics ? 'synced' : 'plain'})`,
          });
          if (resolvedMeta) {
            setTitleInput(resolvedMeta.originalTitle);
            setArtistInput(resolvedMeta.originalArtist);
          }
          await applyLrclibMatch(
            match,
            canonicalId,
            targetLang,
            resolvedMeta
              ? `Resolved to "${resolvedMeta.originalTitle}" by ${resolvedMeta.originalArtist}`
              : undefined,
            { forceRefresh: Boolean(options?.forceFetch) }
          );
        } else if (recommendAiVideo) {
          setIsSearchingLrc(false);
          await runYouTubeAiTranscription({
            videoId,
            title: resolvedTitle || videoId,
            authorName: resolvedAuthor,
            targetLanguage: targetLang,
            reason: customArrangementReason || noNativeSyncedReason,
          });
          return;
        } else {
          setActiveTrack(null);
          setNoNativeMatchReason(
            noNativeSyncedReason ||
              'No native-language synced LRC found on LRCLIB, Kugou, or NetEase for this video. Click AI Transcribe Video or Start Live Listening.'
          );
          pushDebugLog({
            id: `lrc-miss-${Date.now()}`,
            ts: Date.now(),
            stage: 'lrc',
            level: 'warn',
            message: noNativeSyncedReason || 'No native synced LRC match found.',
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to load lyrics for video.';
        setErrorMessage(msg);
        pushDebugLog({
          id: `lrc-err-${Date.now()}`,
          ts: Date.now(),
          stage: 'lrc',
          level: 'error',
          message: msg,
        });
      } finally {
        setIsSearchingLrc(false);
        setLoadingLabel('');
      }
    },
    [
      activeYouTube?.authorName,
      applyLrclibMatch,
      notify,
      pushDebugLog,
      resolveDisplayLayersForSong,
      runYouTubeAiTranscription,
    ]
  );

  const handleLoadYouTubeUrl = useCallback(
    async (urlStr: string, overrideLang?: string) => {
      const targetLang = overrideLang || prefs.targetLanguage;
      const playlistId = extractYouTubePlaylistId(urlStr) ?? undefined;
      setIsLoadingYouTube(true);
      setErrorMessage(null);
      setLrcResults([]);
      setMode('lrc');
      setOverlayVisible(true);

      const el = getActiveMediaElement();
      if (el) el.pause();
      if (uploadedMedia) {
        URL.revokeObjectURL(uploadedMedia.url);
        setUploadedMedia(null);
      }

      try {
        const meta = await fetchYouTubeOembed(urlStr);
        setActiveSample(null);
        setActiveYouTube({
          videoId: meta.videoId,
          playlistId,
          loadKey: `${meta.videoId}:${playlistId || ''}:${Date.now()}`,
          url: meta.canonicalUrl,
          title: meta.title,
          authorName: meta.authorName,
        });
        setIsPlaying(false);
        setCurrentTimeMs(0);
        setTitleInput(meta.title);
        setArtistInput('');
        const canonicalId = `yt:${meta.videoId}`;
        setCurrentVideoId(canonicalId);
        const layers = resolveDisplayLayersForSong(canonicalId);
        setPrefs((prev) => ({ ...prev, offsetMs: 0, ...layers }));

        await fetchLyricsForYouTubeSong(meta.videoId, meta.title, targetLang);
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : 'Failed to load YouTube video.');
      } finally {
        setIsLoadingYouTube(false);
      }
    },
    [
      prefs.targetLanguage,
      getActiveMediaElement,
      uploadedMedia,
      resolveDisplayLayersForSong,
      fetchLyricsForYouTubeSong,
    ]
  );

  // Called automatically when a YouTube playlist advances to another song inside the embed player
  const handlePlaylistVideoChange = useCallback(
    async (info: { videoId: string; title: string; author: string }) => {
      // Abort any in-flight annotation for the previous song
      annotationAbortRef.current?.abort();
      setIsAnnotating(false);
      setLoadingLabel('');
      setErrorMessage(null);
      setCurrentTimeMs(0);
      setLrcResults([]);

      const canonicalId = `yt:${info.videoId}`;
      setCurrentVideoId(canonicalId);
      setActiveYouTube((prev) =>
        prev
          ? {
              ...prev,
              videoId: info.videoId,
              url: `https://www.youtube.com/watch?v=${info.videoId}`,
              title: info.title || '',
              authorName: info.author || '',
            }
          : prev
      );
      if (info.title) {
        setTitleInput(info.title);
        setArtistInput(info.author || '');
      }

      // 1. ALWAYS restore instantly if this song was saved previously (0 API calls!)
      const cached = getCachedTrack(canonicalId, prefs.targetLanguage);
      if (cached) {
        setActiveTrack(cached);
        setWasFromCache(true);
        setCurrentParsedLines(
          cached.lines.map((l) => ({ startTimeMs: l.startTimeMs, original: l.original }))
        );
        const layers = resolveDisplayLayersForSong(canonicalId, cached);
        setPrefs((prev) => ({
          ...prev,
          offsetMs: cached.offsetMs ?? 0,
          ...layers,
        }));
        notify(`Restored saved lyrics for "${cached.title}" (0 API calls)`);
        return;
      }

      // 2. Unsaved playlist song: clear previous song's lyrics cleanly & restore this song's saved layers (or global default)
      setActiveTrack(null);
      setWasFromCache(false);
      setCurrentParsedLines([]);
      const layers = resolveDisplayLayersForSong(canonicalId);
      setPrefs((prev) => ({
        ...prev,
        offsetMs: 0,
        ...layers,
      }));

      // 3. Only auto-fetch unsaved playlist songs if user enabled Auto-fetch
      if (prefs.autoFetchNewSongs) {
        await fetchLyricsForYouTubeSong(info.videoId, info.title, prefs.targetLanguage);
      }
    },
    [
      prefs.targetLanguage,
      prefs.autoFetchNewSongs,
      notify,
      resolveDisplayLayersForSong,
      fetchLyricsForYouTubeSong,
    ]
  );

  const initialBootRef = useRef(false);

  const handleUpdatePrefs = useCallback(
    (partial: Partial<OverlayPreferences>) => {
      const hasLayerChange =
        typeof partial.showOriginal === 'boolean' ||
        typeof partial.showPronunciation === 'boolean' ||
        typeof partial.showTranslation === 'boolean';

      setPrefs((prev) => {
        const next: OverlayPreferences = {
          ...prev,
          ...partial,
          position: partial.position ? { ...partial.position } : prev.position,
        };

        if (hasLayerChange && currentVideoId) {
          // Remember Original / Pronunciation / Translation per song without overwriting global defaults for other songs
          saveSongDisplayLayers(
            currentVideoId,
            {
              showOriginal: next.showOriginal,
              showPronunciation: next.showPronunciation,
              showTranslation: next.showTranslation,
            },
            next.targetLanguage
          );
          const storedGlobal = loadOverlayPreferences();
          saveOverlayPreferences({
            ...next,
            showOriginal: storedGlobal.showOriginal,
            showPronunciation: storedGlobal.showPronunciation,
            showTranslation: storedGlobal.showTranslation,
          });
        } else {
          saveOverlayPreferences(next);
        }

        return next;
      });

      if (hasLayerChange && currentVideoId) {
        setActiveTrack((prev) =>
          prev && prev.videoId === currentVideoId
            ? {
                ...prev,
                displayLayers: {
                  showOriginal: partial.showOriginal ?? prev.displayLayers?.showOriginal ?? prefs.showOriginal,
                  showPronunciation:
                    partial.showPronunciation ??
                    prev.displayLayers?.showPronunciation ??
                    prefs.showPronunciation,
                  showTranslation:
                    partial.showTranslation ??
                    prev.displayLayers?.showTranslation ??
                    prefs.showTranslation,
                },
              }
            : prev
        );
        setCachedTracks(listCachedTracks());
      }

      // Persist per-song timing sync offset whenever user adjusts -0.5s / +0.5s
      if (typeof partial.offsetMs === 'number' && currentVideoId) {
        updateCachedTrackOffset(currentVideoId, prefs.targetLanguage, partial.offsetMs);
        setCachedTracks(listCachedTracks());
      }
    },
    [
      currentVideoId,
      prefs.targetLanguage,
      prefs.showOriginal,
      prefs.showPronunciation,
      prefs.showTranslation,
    ]
  );

  const handleTargetLanguageChange = useCallback(
    (nextLang: string) => {
      handleUpdatePrefs({ targetLanguage: nextLang });
      liveBridgeRef.current?.setTargetLanguage(nextLang);
      if (mode === 'lrc' && currentParsedLines.length > 0) {
        void runBatchAnnotation({
          videoId: currentVideoId,
          title: activeTrack?.title || activeSample?.title || titleInput,
          artist: activeTrack?.artist || activeSample?.artist || artistInput,
          lines: currentParsedLines,
          targetLanguage: nextLang,
          provider: activeTrack?.provider,
          durationSec: activeTrack?.durationSec,
        });
      }
    },
    [
      handleUpdatePrefs,
      mode,
      currentParsedLines,
      currentVideoId,
      activeTrack,
      activeSample,
      titleInput,
      artistInput,
      runBatchAnnotation,
    ]
  );

  const handleModelPreferenceChange = useCallback(
    (nextModel: string) => {
      handleUpdatePrefs({ modelPreference: nextModel });
      liveBridgeRef.current?.setModelPreference(nextModel);
      if (mode === 'lrc' && currentParsedLines.length > 0) {
        void runBatchAnnotation({
          videoId: currentVideoId,
          title: activeTrack?.title || activeSample?.title || titleInput,
          artist: activeTrack?.artist || activeSample?.artist || artistInput,
          lines: currentParsedLines,
          targetLanguage: prefs.targetLanguage,
          model: nextModel,
          forceRefresh: true,
        });
      }
    },
    [
      handleUpdatePrefs,
      mode,
      currentParsedLines,
      currentVideoId,
      activeTrack,
      activeSample,
      titleInput,
      artistInput,
      prefs.targetLanguage,
      runBatchAnnotation,
    ]
  );

  const handleSelectSample = useCallback(
    (sample: SampleTrack) => {
      const el = getActiveMediaElement();
      if (el) el.pause();
      if (uploadedMedia) {
        URL.revokeObjectURL(uploadedMedia.url);
        setUploadedMedia(null);
      }
      setActiveYouTube(null);

      setMode('lrc');
      setActiveSample(sample);
      setIsPlaying(false);
      setCurrentTimeMs(0);
      setDurationMs(sample.durationSec * 1000);
      setTitleInput(sample.youtubeStyleTitle);
      setArtistInput(sample.artist);
      setCurrentVideoId(sample.id);
      setLrcResults([]);
      const sampleLayers = resolveDisplayLayersForSong(sample.id);
      setPrefs((prev) => ({ ...prev, offsetMs: 0, ...sampleLayers }));

      void runBatchAnnotation({
        videoId: sample.id,
        title: sample.title,
        artist: sample.artist,
        lines: parseLrc(sample.lrcText),
        targetLanguage: prefs.targetLanguage,
      });
    },
    [
      getActiveMediaElement,
      uploadedMedia,
      resolveDisplayLayersForSong,
      runBatchAnnotation,
      prefs.targetLanguage,
    ]
  );

  // Boot cleanly onto the first original built-in sample track (no third-party media hardcoded)
  useEffect(() => {
    if (initialBootRef.current) return;
    initialBootRef.current = true;
    if (SAMPLE_TRACKS[0]) {
      handleSelectSample(SAMPLE_TRACKS[0]);
    }
  }, [handleSelectSample]);

  const handleUploadLocalMedia = useCallback(
    (file: File) => {
      const el = getActiveMediaElement();
      if (el) el.pause();
      if (uploadedMedia) {
        URL.revokeObjectURL(uploadedMedia.url);
      }
      setActiveYouTube(null);

      const url = URL.createObjectURL(file);
      const isVideo = file.type.startsWith('video/');
      const cleanName = file.name.replace(/\.[^.]+$/, '');
      const parsed = cleanVideoTitle(cleanName);

      setUploadedMedia({ url, name: cleanName, isVideo });
      setActiveSample(null);
      setIsPlaying(false);
      setCurrentTimeMs(0);
      setDurationMs(0);
      setTitleInput(parsed.title || cleanName);
      setArtistInput(parsed.artist);
      const localId = `local:${cleanName}`;
      setCurrentVideoId(localId);
      const localLayers = resolveDisplayLayersForSong(localId);
      setPrefs((prev) => ({ ...prev, offsetMs: 0, ...localLayers }));
      notify(`Loaded ${file.name} — click Fetch LRC or switch to Live Audio`);
    },
    [getActiveMediaElement, uploadedMedia, resolveDisplayLayersForSong, notify]
  );

  const handleSearchLrclib = useCallback(async () => {
    if (!titleInput.trim()) return;
    setIsSearchingLrc(true);
    setErrorMessage(null);
    setLrcResults([]);

    try {
      const cleaned = cleanVideoTitle(titleInput);
      const trackName = cleaned.title || titleInput.trim();
      const artistName = artistInput.trim() || cleaned.artist;

      const { match, candidates, resolvedMeta, trace } = await lookupLrclibTrack({
        trackName,
        artistName: artistName || undefined,
        duration: durationMs > 0 ? Math.round(durationMs / 1000) : undefined,
        query: cleaned.query,
        rawTitle: titleInput,
        videoId: activeYouTube?.videoId,
        lrclibOnly: prefs.lrclibOnly ?? true,
      });

      if (Array.isArray(trace)) {
        for (const msg of trace) {
          pushDebugLog({
            id: `lrc-q-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            ts: Date.now(),
            stage: 'lrc',
            level: 'info',
            message: msg,
          });
        }
      }

      setLrcResults(candidates);

      if (match) {
        const cacheId = activeYouTube ? `yt:${activeYouTube.videoId}` : `lrclib:${match.id}`;
        setCurrentVideoId(cacheId);
        await applyLrclibMatch(
          match,
          cacheId,
          prefs.targetLanguage,
          resolvedMeta
            ? `Resolved to "${resolvedMeta.originalTitle}" by ${resolvedMeta.originalArtist}`
            : undefined
        );
      } else {
        setErrorMessage(
          'No lyrics found on LRCLIB, Kugou, or NetEase for this query. Try simplifying the title or switch to Live Audio listening.'
        );
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Lyrics search failed.');
    } finally {
      setIsSearchingLrc(false);
    }
  }, [titleInput, artistInput, durationMs, activeYouTube, applyLrclibMatch, prefs.targetLanguage, pushDebugLog]);

  const handleSelectLrclibTrack = useCallback(
    (track: LrclibTrack) => {
      const cacheId = activeYouTube ? `yt:${activeYouTube.videoId}` : `lrclib:${track.id}`;
      setCurrentVideoId(cacheId);
      setNoNativeMatchReason(undefined);
      void applyLrclibMatch(track, cacheId, prefs.targetLanguage, undefined, {
        forceRefresh: true,
      });
    },
    [activeYouTube, applyLrclibMatch, prefs.targetLanguage]
  );

  const handleApplyCustomLrc = useCallback(
    (lrcText: string) => {
      const id = activeYouTube ? `yt:${activeYouTube.videoId}` : `custom:${Date.now()}`;
      setCurrentVideoId(id);
      const parsed = parseLrc(lrcText);
      const lines =
        parsed.length > 0
          ? parsed
          : parsePlainLyricsToTimedLines(lrcText, Math.round(durationMs / 1000) || 180);
      void runBatchAnnotation({
        videoId: id,
        title: titleInput.trim() || 'Custom LRC Track',
        artist: artistInput.trim(),
        lines,
        targetLanguage: prefs.targetLanguage,
        forceRefresh: true,
      });
    },
    [activeYouTube, durationMs, titleInput, artistInput, runBatchAnnotation, prefs.targetLanguage]
  );

  const handleTogglePlay = useCallback(async () => {
    if (activeYouTube) {
      if (isPlaying) {
        ytPlayerRef.current?.pause();
      } else {
        ytPlayerRef.current?.play();
      }
      return;
    }

    const el = getActiveMediaElement();
    if (!el) return;
    if (el.paused) {
      try {
        await el.play();
        setIsPlaying(true);
      } catch {
        setErrorMessage('Browser prevented autoplay — click Play again to start audio.');
      }
    } else {
      el.pause();
      setIsPlaying(false);
    }
  }, [activeYouTube, isPlaying, getActiveMediaElement]);

  const handleSeekToMs = useCallback(
    (ms: number) => {
      const clampedMs = Math.max(0, Math.min(durationMs || ms, ms));
      if (activeYouTube) {
        ytPlayerRef.current?.seekToMs(clampedMs);
        setCurrentTimeMs(clampedMs);
        return;
      }
      const el = getActiveMediaElement();
      if (el) {
        el.currentTime = clampedMs / 1000;
      }
      setCurrentTimeMs(clampedMs);
    },
    [activeYouTube, getActiveMediaElement, durationMs]
  );

  const handleToggleMute = useCallback(() => {
    setIsMuted((prev) => {
      const next = !prev;
      if (activeYouTube) {
        ytPlayerRef.current?.setMuted(next);
      }
      return next;
    });
  }, [activeYouTube]);

  const handleSetPlaybackRate = useCallback(
    (rate: number) => {
      const clamped = Math.max(0.25, Math.min(2, Math.round(rate * 100) / 100));
      setPlaybackRate(clamped);
      if (activeYouTube) {
        ytPlayerRef.current?.setPlaybackRate(clamped);
        return;
      }
      const el = getActiveMediaElement();
      if (el) {
        el.playbackRate = clamped;
      }
    },
    [activeYouTube, getActiveMediaElement]
  );

  const handleStartLive = useCallback(async () => {
    setErrorMessage(null);
    setMode('live');
    setActiveTab('studio');
    setOverlayVisible(true);
    setLiveLines([]);
    const mediaEl = liveSource === 'media-element' ? getActiveMediaElement() : null;
    liveBridgeRef.current?.setModelPreference(prefs.modelPreference || 'auto');
    await liveBridgeRef.current?.start(liveSource, prefs.targetLanguage, {
      mediaElement: mediaEl,
      trackTitle: activeYouTube?.title || activeSample?.title || titleInput || '',
      getVideoTimeMs: () => currentTimeMsRef.current,
      getIsPaused: () => !isPlayingRef.current,
    });
  }, [
    liveSource,
    getActiveMediaElement,
    prefs.modelPreference,
    prefs.targetLanguage,
    activeYouTube,
    activeSample,
    titleInput,
  ]);

  const handleStopLive = useCallback(() => {
    liveBridgeRef.current?.stop();
  }, []);

  const handleSaveCustomTimings = useCallback(
    (
      updatedLines: AnnotatedLine[],
      options?: { resetOffset?: boolean; reason?: 'tap-sync' | 'edit' | 'drift-sync' }
    ) => {
      if (!activeTrack) return;
      const shouldResetOffset = options?.resetOffset !== false;
      const nextOffsetMs = shouldResetOffset ? 0 : prefs.offsetMs;
      const updatedTrack: AnnotatedTrack = {
        ...activeTrack,
        lines: updatedLines,
        isTimingEstimated: false,
        offsetMs: nextOffsetMs,
        cachedAt: Date.now(),
      };
      setActiveTrack(updatedTrack);
      setCurrentParsedLines(
        updatedLines.map((l) => ({ startTimeMs: l.startTimeMs, original: l.original }))
      );
      saveCachedTrack(updatedTrack);
      setCachedTracks(listCachedTracks());
      if (shouldResetOffset) {
        handleUpdatePrefs({ offsetMs: 0 });
      }
      notify(
        options?.reason === 'edit'
          ? `Saved lyric edits for "${updatedTrack.title}"`
          : options?.reason === 'drift-sync'
            ? `Saved 2-point drift calibration for "${updatedTrack.title}"`
            : `Saved custom Tap-to-Sync timings for "${updatedTrack.title}"`
      );
    },
    [activeTrack, prefs.offsetMs, handleUpdatePrefs, notify]
  );

  const handleLookupWord = useCallback(
    async (params: { word: string; line: string }) => {
      return lookupWordBreakdown({
        word: params.word,
        line: params.line,
        targetLanguage: prefs.targetLanguage,
        trackTitle: activeTrack?.title || activeYouTube?.title || titleInput || undefined,
        model: prefs.modelPreference || 'auto',
      });
    },
    [prefs.targetLanguage, prefs.modelPreference, activeTrack?.title, activeYouTube?.title, titleInput]
  );

  const isLiveRunning =
    liveState.status === 'listening' ||
    liveState.status === 'connecting' ||
    liveState.status === 'reconnecting';

  const overlayLines = mode === 'live' ? liveLines : (activeTrack?.lines ?? []);

  const liveVirtualTrack: AnnotatedTrack | null = useMemo(() => {
    if (mode !== 'live') return activeTrack;
    return {
      cacheKey: 'live-session',
      videoId: 'live-session',
      title: activeYouTube?.title || activeSample?.title || titleInput || 'Live Listening Session',
      artist:
        liveSource === 'tab-audio'
          ? 'Browser Tab Audio Capture'
          : 'Local Player Capture',
      source: 'live',
      detectedLanguage: liveMeta.detectedLanguage,
      pronunciationSystem: liveMeta.pronunciationSystem,
      targetLanguage: prefs.targetLanguage,
      lines: liveLines,
      cachedAt: Date.now(),
    };
  }, [
    mode,
    activeTrack,
    activeYouTube,
    activeSample,
    titleInput,
    liveSource,
    liveMeta,
    prefs.targetLanguage,
    liveLines,
  ]);

  // Auto-save finalized Live Mode captures per song when listening to a YouTube/sample song
  useEffect(() => {
    if (mode !== 'live' || liveLines.length === 0 || !currentVideoId) return;
    const liveTrackToSave: AnnotatedTrack = {
      cacheKey: buildCacheKey(currentVideoId, prefs.targetLanguage),
      videoId: currentVideoId,
      title: activeYouTube?.title || activeSample?.title || titleInput || 'Live Captured Track',
      artist: activeYouTube?.authorName || activeSample?.artist || artistInput || 'Live Capture',
      source: 'live',
      detectedLanguage: liveMeta.detectedLanguage,
      pronunciationSystem: liveMeta.pronunciationSystem,
      targetLanguage: prefs.targetLanguage,
      offsetMs: prefs.offsetMs,
      lines: liveLines,
      cachedAt: Date.now(),
    };
    saveCachedTrack(liveTrackToSave);
    setCachedTracks(listCachedTracks());
  }, [
    mode,
    liveLines,
    currentVideoId,
    prefs.targetLanguage,
    prefs.offsetMs,
    activeYouTube,
    activeSample,
    titleInput,
    artistInput,
    liveMeta,
  ]);

  const overlayState = useMemo(
    () => ({
      mode,
      track: liveVirtualTrack,
      lines: overlayLines,
      currentTimeMs,
      videoDurationSec: durationMs > 5000 ? Math.round(durationMs / 1000) : undefined,
      playbackRate,
      interimText: mode === 'live' ? liveState.interimText : '',
      liveStatus: liveState.status,
      isLoading: mode === 'lrc' && (isAnnotating || isSearchingLrc || isLoadingYouTube),
      loadingLabel: loadingLabel || (isSearchingLrc ? 'Searching LRCLIB...' : undefined),
      error: mode === 'live' ? liveState.error : errorMessage,
      isSavedFromCache: mode === 'lrc' && wasFromCache,
      candidates: lrcResults,
      searchQueryHint: titleInput || activeYouTube?.title || activeSample?.title || '',
      noNativeMatchReason: mode === 'lrc' ? noNativeMatchReason : undefined,
      emptyPrompt:
        mode === 'lrc' && activeYouTube && !activeTrack && !noNativeMatchReason
          ? `No saved lyrics yet for "${activeYouTube.title || activeYouTube.videoId}".`
          : undefined,
      emptyActionLabel:
        mode === 'lrc' && activeYouTube && !activeTrack && !noNativeMatchReason
          ? 'Load & Save Lyrics for This Song'
          : undefined,
      debugLogs,
      prefs,
    }),
    [
      mode,
      liveVirtualTrack,
      overlayLines,
      currentTimeMs,
      durationMs,
      playbackRate,
      liveState.interimText,
      liveState.status,
      liveState.error,
      errorMessage,
      wasFromCache,
      lrcResults,
      titleInput,
      activeSample,
      noNativeMatchReason,
      activeYouTube,
      activeTrack,
      isAnnotating,
      isSearchingLrc,
      isLoadingYouTube,
      loadingLabel,
      debugLogs,
      prefs,
    ]
  );

  const overlayCallbacks = useMemo(
    () => ({
      onUpdatePrefs: handleUpdatePrefs,
      onTargetLanguageChange: handleTargetLanguageChange,
      onSeekToMs: mode === 'lrc' ? handleSeekToMs : undefined,
      onSetPlaybackRate: handleSetPlaybackRate,
      onLoadCurrentSong:
        mode === 'lrc' && activeYouTube
          ? () =>
              void fetchLyricsForYouTubeSong(
                activeYouTube.videoId,
                activeYouTube.title,
                prefs.targetLanguage,
                { forceFetch: true }
              )
          : undefined,
      onRefreshSong:
        mode === 'lrc' && activeYouTube
          ? () =>
              void fetchLyricsForYouTubeSong(
                activeYouTube.videoId,
                activeYouTube.title,
                prefs.targetLanguage,
                { forceFetch: true }
              )
          : mode === 'lrc' && currentParsedLines.length > 0
            ? () =>
                void runBatchAnnotation({
                  videoId: currentVideoId,
                  title: activeTrack?.title || titleInput,
                  artist: activeTrack?.artist || artistInput,
                  lines: currentParsedLines,
                  targetLanguage: prefs.targetLanguage,
                  forceRefresh: true,
                })
            : undefined,
      onSelectCandidate: handleSelectLrclibTrack,
      onManualSearchLrclib: async (query: string) => {
        const results = await searchLrclib(
          query,
          durationMs > 0 ? Math.round(durationMs / 1000) : undefined,
          prefs.lrclibOnly ?? true
        );
        setLrcResults(results);
        return results;
      },
      onSaveCustomTimings: mode === 'lrc' ? handleSaveCustomTimings : undefined,
      onLookupWord: handleLookupWord,
      onAnnotateLine: async ({
        line,
        previousLines,
      }: {
        line: string;
        previousLines: string[];
      }) => {
        const res = await annotateSingleLiveLine({
          line,
          previousLines,
          targetLanguage: prefs.targetLanguage,
          model: prefs.modelPreference || 'auto',
        });
        return {
          pronunciation: res.pronunciation ?? '',
          translation: res.translation ?? '',
        };
      },
      onToggleVisible: () => setOverlayVisible((v) => !v),
      onClearDebugLogs: clearDebugLogs,
      onStartLiveMode: () => void handleStartLive(),
      onTranscribeYouTubeVideo:
        mode === 'lrc' && activeYouTube
          ? () =>
              void runYouTubeAiTranscription({
                videoId: activeYouTube.videoId,
                title: activeYouTube.title || titleInput,
                authorName: activeYouTube.authorName,
                targetLanguage: prefs.targetLanguage,
              })
          : undefined,
      onCopySuccess: notify,
      onClose: () => setOverlayVisible(false),
    }),
    [
      handleUpdatePrefs,
      handleTargetLanguageChange,
      mode,
      handleSeekToMs,
      handleSetPlaybackRate,
      activeYouTube,
      fetchLyricsForYouTubeSong,
      prefs.targetLanguage,
      currentParsedLines,
      runBatchAnnotation,
      runYouTubeAiTranscription,
      currentVideoId,
      activeTrack,
      titleInput,
      artistInput,
      handleSelectLrclibTrack,
      durationMs,
      handleSaveCustomTimings,
      handleLookupWord,
      clearDebugLogs,
      handleStartLive,
      notify,
    ]
  );

  return (
    <div className="min-h-screen bg-[#0B0D11] text-[#F1F3F7]">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 border-b border-white/[0.08] bg-[#0B0D11]/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-8 px-6 py-3.5">
          {/* Zone 1: Single-element Brand Wordmark */}
          <button
            type="button"
            onClick={() => setActiveTab('studio')}
            className="font-display text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0"
          >
            LyricLens
          </button>

          {/* Zone 2: Clean single-line text navigation links */}
          <nav className="flex items-center gap-7 text-sm font-medium">
            {(
              [
                ['studio', 'Studio'],
                ['transcript', 'Saved Lyrics'],
                ['extension', 'Chrome Extension'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`relative py-1 transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === id
                    ? 'text-amber-400 after:absolute after:inset-x-0 after:-bottom-3.5 after:h-0.5 after:bg-amber-400'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </nav>

          {/* Zone 3: Single Primary Action */}
          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={isLiveRunning ? handleStopLive : () => void handleStartLive()}
              className={`inline-flex h-9 items-center gap-2 rounded-lg px-4 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                isLiveRunning
                  ? 'border border-red-500/40 bg-red-500/15 text-red-200 hover:bg-red-500/25'
                  : 'bg-amber-500 text-[#0B0D11] hover:bg-amber-400'
              }`}
            >
              {isLiveRunning ? (
                <>
                  <Square className="h-3.5 w-3.5" />
                  Stop Live Listen
                </>
              ) : (
                <>
                  <AudioLines className="h-3.5 w-3.5" />
                  Start Live Listen
                </>
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Container */}
      <main className="mx-auto max-w-[1440px] px-6 py-6">
        {activeTab === 'studio' && (
          <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
            <div className="lg:col-span-8">
              <MediaStage
                activeSample={activeSample}
                activeYouTube={activeYouTube}
                youtubeUrlInput={youtubeUrlInput}
                onYoutubeUrlInputChange={setYoutubeUrlInput}
                onLoadYouTubeUrl={(url) => void handleLoadYouTubeUrl(url)}
                onYouTubeVideoChange={(info) => void handlePlaylistVideoChange(info)}
                isLoadingYouTube={isLoadingYouTube}
                uploadedMedia={uploadedMedia}
                audioUrl={sampleAudioUrl}
                audioRef={audioRef}
                videoRef={videoRef}
                ytPlayerRef={ytPlayerRef}
                isPlaying={isPlaying}
                currentTimeMs={currentTimeMs}
                durationMs={durationMs}
                isMuted={isMuted}
                overlayVisible={overlayVisible}
                overlayState={overlayState}
                overlayCallbacks={overlayCallbacks}
                samples={SAMPLE_TRACKS}
                onTogglePlay={() => void handleTogglePlay()}
                onSeekToMs={handleSeekToMs}
                onToggleMute={handleToggleMute}
                onToggleOverlayVisible={() => setOverlayVisible((v) => !v)}
                onResetOverlayPos={() => handleUpdatePrefs({ position: { x: 24, y: 24 } })}
                onSelectSample={handleSelectSample}
                onTimeUpdate={(ms) => setCurrentTimeMs(ms)}
                onLoadedMetadata={(dur) => {
                  if (Number.isFinite(dur) && dur > 0) setDurationMs(dur);
                }}
                onPlayingChange={(playing) => setIsPlaying(playing)}
                onPlaybackRateChange={(rate) => setPlaybackRate(Math.round(rate * 100) / 100)}
                onEnded={() => setIsPlaying(false)}
              />
            </div>

            <div className="lg:col-span-4">
              <StudioInspector
                mode={mode}
                onModeChange={(nextMode) => {
                  if (nextMode === 'lrc' && isLiveRunning) {
                    handleStopLive();
                  }
                  setMode(nextMode);
                  setErrorMessage(null);
                }}
                titleInput={titleInput}
                onTitleInputChange={setTitleInput}
                artistInput={artistInput}
                onArtistInputChange={setArtistInput}
                targetLanguage={prefs.targetLanguage}
                onTargetLanguageChange={handleTargetLanguageChange}
                modelPreference={prefs.modelPreference || 'auto'}
                onModelPreferenceChange={handleModelPreferenceChange}
                autoFetchNewSongs={Boolean(prefs.autoFetchNewSongs)}
                onAutoFetchNewSongsChange={(enabled) =>
                  handleUpdatePrefs({ autoFetchNewSongs: enabled })
                }
                lrclibOnly={prefs.lrclibOnly ?? true}
                onLrclibOnlyChange={(enabled) =>
                  handleUpdatePrefs({ lrclibOnly: enabled })
                }
                isSearchingLrc={isSearchingLrc}
                isAnnotating={isAnnotating}
                lrcResults={lrcResults}
                activeTrack={activeTrack}
                wasFromCache={wasFromCache}
                errorMessage={errorMessage}
                liveState={liveState}
                liveSource={liveSource}
                audioLevel={audioLevel}
                onLiveSourceChange={setLiveSource}
                onSearchLrclib={() => void handleSearchLrclib()}
                onSelectLrclibTrack={handleSelectLrclibTrack}
                onApplyCustomLrc={handleApplyCustomLrc}
                onReannotateCurrent={() => {
                  if (currentParsedLines.length === 0) return;
                  void runBatchAnnotation({
                    videoId: currentVideoId,
                    title: activeTrack?.title || titleInput,
                    artist: activeTrack?.artist || artistInput,
                    lines: currentParsedLines,
                    targetLanguage: prefs.targetLanguage,
                    forceRefresh: true,
                  });
                }}
                onUploadLocalMedia={handleUploadLocalMedia}
                onStartLive={() => void handleStartLive()}
                onStopLive={handleStopLive}
                debugLogs={debugLogs}
                showLogs={Boolean(prefs.showLogs)}
                onToggleLogs={() => handleUpdatePrefs({ showLogs: !prefs.showLogs })}
                onClearDebugLogs={clearDebugLogs}
              />
            </div>
          </div>
        )}

        {activeTab === 'transcript' && (
          <TranscriptCacheView
            activeTrack={liveVirtualTrack}
            lines={overlayLines}
            cachedTracks={cachedTracks}
            onSeekAndPreview={(ms) => {
              handleSeekToMs(ms);
              setActiveTab('studio');
            }}
            onLoadCachedTrack={(track) => {
              setMode('lrc');
              setActiveTrack(track);
              setWasFromCache(true);
              setCurrentVideoId(track.videoId);
              setCurrentParsedLines(
                track.lines.map((l) => ({ startTimeMs: l.startTimeMs, original: l.original }))
              );
              const layers = resolveDisplayLayersForSong(track.videoId, track);
              setPrefs((prev) => ({
                ...prev,
                targetLanguage: track.targetLanguage,
                offsetMs: track.offsetMs ?? 0,
                ...layers,
              }));
              setActiveTab('studio');
              notify(`Loaded "${track.title}" from local cache`);
            }}
            onDeleteCachedTrack={(key) => {
              deleteCachedTrack(key);
              setCachedTracks(listCachedTracks());
              notify('Removed track from local cache');
            }}
            onClearAllCache={() => {
              clearAllCachedTracks();
              setCachedTracks([]);
              notify('Cleared all cached annotations');
            }}
            onExportBackup={() => {
              const payload = exportLocalBackup();
              const blob = new Blob([JSON.stringify(payload, null, 2)], {
                type: 'application/json;charset=utf-8',
              });
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = buildBackupFilename();
              a.click();
              setTimeout(() => URL.revokeObjectURL(url), 1000);
              notify(`Exported ${payload.tracks.length} saved song(s) and settings`);
            }}
            onImportBackup={(jsonText) => {
              try {
                const summary = importLocalBackup(jsonText);
                setCachedTracks(listCachedTracks());
                if (summary.prefsImported) {
                  setPrefs(loadOverlayPreferences());
                }
                notify(
                  `Imported ${summary.tracksImported} song(s)${summary.prefsImported ? ' and settings' : ''}`
                );
              } catch (err) {
                notify(err instanceof Error ? err.message : 'Invalid backup file');
              }
            }}
            onNotify={notify}
          />
        )}

        {activeTab === 'extension' && <ExtensionGuideView onNotify={notify} />}
      </main>

      {/* Quiet Toast Notification */}
      {toast && (
        <div
          role="status"
          className="fixed bottom-5 right-6 z-50 rounded-lg border border-amber-500/35 bg-[#141821]/95 px-4 py-2.5 text-xs font-medium text-amber-200 shadow-2xl backdrop-blur-md"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
