import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AudioLines, Square } from 'lucide-react';
import {
  type AnnotatedLine,
  type AnnotatedTrack,
  type LiveSessionState,
  type LrclibTrack,
  type OverlayPreferences,
  type PipelineMode,
  type SampleTrack,
} from './shared/types.ts';
import { SAMPLE_TRACKS } from './shared/sampleTracks.ts';
import { synthesizeSampleTrackWavUrl } from './shared/audioSynth.ts';
import { buildCacheKey, cleanVideoTitle, parseLrc } from './shared/lrcParser.ts';
import { annotateLyricsBatch, lookupLrclibTrack } from './services/apiClient.ts';
import {
  clearAllCachedTracks,
  deleteCachedTrack,
  getCachedTrack,
  listCachedTracks,
  loadOverlayPreferences,
  saveCachedTrack,
  saveOverlayPreferences,
} from './services/cacheStore.ts';
import { LiveAudioBridge, type LiveAudioInputSource } from './services/liveAudioBridge.ts';
import { MediaStage } from './components/MediaStage.tsx';
import { StudioInspector } from './components/StudioInspector.tsx';
import { TranscriptCacheView } from './components/TranscriptCacheView.tsx';
import { ExtensionGuideView } from './components/ExtensionGuideView.tsx';

type ActiveTab = 'studio' | 'transcript' | 'extension';

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('studio');
  const [mode, setMode] = useState<PipelineMode>('lrc');

  // Media playback state
  const [activeSample, setActiveSample] = useState<SampleTrack | null>(SAMPLE_TRACKS[0]);
  const [uploadedMedia, setUploadedMedia] = useState<{
    url: string;
    name: string;
    isVideo: boolean;
  } | null>(null);
  const [sampleAudioUrl, setSampleAudioUrl] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTimeMs, setCurrentTimeMs] = useState(0);
  const [durationMs, setDurationMs] = useState(SAMPLE_TRACKS[0].durationSec * 1000);
  const [isMuted, setIsMuted] = useState(false);

  // Overlay preferences & visibility
  const [prefs, setPrefs] = useState<OverlayPreferences>(() => loadOverlayPreferences());
  const [overlayVisible, setOverlayVisible] = useState(true);

  // Mode A: Synced LRC & Batch Annotation
  const [titleInput, setTitleInput] = useState(SAMPLE_TRACKS[0].youtubeStyleTitle);
  const [artistInput, setArtistInput] = useState(SAMPLE_TRACKS[0].artist);
  const [isSearchingLrc, setIsSearchingLrc] = useState(false);
  const [isAnnotating, setIsAnnotating] = useState(false);
  const [loadingLabel, setLoadingLabel] = useState<string>('');
  const [lrcResults, setLrcResults] = useState<LrclibTrack[]>([]);
  const [activeTrack, setActiveTrack] = useState<AnnotatedTrack | null>(null);
  const [wasFromCache, setWasFromCache] = useState(false);
  const [currentRawLrc, setCurrentRawLrc] = useState<string>(SAMPLE_TRACKS[0].lrcText);
  const [currentVideoId, setCurrentVideoId] = useState<string>(SAMPLE_TRACKS[0].id);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [cachedTracks, setCachedTracks] = useState<AnnotatedTrack[]>(() => listCachedTracks());

  // Mode B: Live Audio Transcription
  const [liveSource, setLiveSource] = useState<LiveAudioInputSource>('microphone');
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

  // Toast feedback
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const liveBridgeRef = useRef<LiveAudioBridge | null>(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2600);
  }, []);

  const getActiveMediaElement = useCallback((): HTMLMediaElement | null => {
    return uploadedMedia?.isVideo ? videoRef.current : audioRef.current;
  }, [uploadedMedia]);

  // Synthesize playable studio WAV backing track whenever activeSample changes
  useEffect(() => {
    if (!activeSample || uploadedMedia) {
      setSampleAudioUrl(null);
      return;
    }
    const url = synthesizeSampleTrackWavUrl(activeSample);
    setSampleAudioUrl(url);
    setDurationMs(activeSample.durationSec * 1000);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [activeSample, uploadedMedia]);

  // High-frequency requestAnimationFrame clock for buttery-smooth karaoke line sync while playing
  useEffect(() => {
    if (!isPlaying) return;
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
  }, [isPlaying, getActiveMediaElement]);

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
          if (existingIdx >= 0) {
            const copy = [...prev];
            copy[existingIdx] = line;
            return copy;
          }
          return [...prev, line];
        });
        if (meta) {
          setLiveMeta(meta);
        }
      },
      onAudioLevel: (rms) => setAudioLevel(rms),
    });
    liveBridgeRef.current = bridge;
    return () => {
      bridge.stop();
      liveBridgeRef.current = null;
    };
  }, []);

  // Run batch annotation on parsed LRC (with localStorage caching)
  const runBatchAnnotation = useCallback(
    async (params: {
      videoId: string;
      title: string;
      artist: string;
      lrcText: string;
      targetLanguage: string;
      forceRefresh?: boolean;
    }) => {
      const parsed = parseLrc(params.lrcText);
      if (parsed.length === 0) {
        setErrorMessage('No valid [mm:ss.xx] timestamped lines found in this LRC.');
        return;
      }

      setErrorMessage(null);

      if (!params.forceRefresh) {
        const cached = getCachedTrack(params.videoId, params.targetLanguage);
        if (cached) {
          setActiveTrack(cached);
          setWasFromCache(true);
          return;
        }
      }

      setIsAnnotating(true);
      setWasFromCache(false);
      setLoadingLabel(
        `Annotating ${parsed.length} lines into ${params.targetLanguage} with gemini-4-hydrogen...`
      );

      try {
        const response = await annotateLyricsBatch({
          lines: parsed,
          targetLanguage: params.targetLanguage,
          trackTitle: params.title,
          artist: params.artist,
        });

        const annotatedTrack: AnnotatedTrack = {
          cacheKey: buildCacheKey(params.videoId, params.targetLanguage),
          videoId: params.videoId,
          title: params.title,
          artist: params.artist,
          source: 'lrc',
          detectedLanguage: response.detectedLanguage,
          pronunciationSystem: response.pronunciationSystem,
          targetLanguage: params.targetLanguage,
          cachedAt: Date.now(),
          lines: response.lines.map((line, index) => ({
            id: `${params.videoId}-${index}-${line.startTimeMs}`,
            startTimeMs: line.startTimeMs,
            original: line.original,
            pronunciation: line.pronunciation,
            translation: line.translation,
            isFinal: true,
          })),
        };

        saveCachedTrack(annotatedTrack);
        setActiveTrack(annotatedTrack);
        setCachedTracks(listCachedTracks());
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Batch annotation failed. Check your Gemini secret.';
        setErrorMessage(message);
        // Still display raw un-annotated timestamped lines so playback sync remains usable
        setActiveTrack({
          cacheKey: buildCacheKey(params.videoId, params.targetLanguage),
          videoId: params.videoId,
          title: params.title,
          artist: params.artist,
          source: 'lrc',
          detectedLanguage: 'Pending annotation',
          pronunciationSystem: 'Unavailable',
          targetLanguage: params.targetLanguage,
          cachedAt: Date.now(),
          lines: parsed.map((line, idx) => ({
            id: `${params.videoId}-raw-${idx}`,
            startTimeMs: line.startTimeMs,
            original: line.original,
            pronunciation: '',
            translation: '',
            isFinal: true,
          })),
        });
      } finally {
        setIsAnnotating(false);
        setLoadingLabel('');
      }
    },
    []
  );

  // Auto-load & annotate the initial Mandarin sample track on mount
  const initialBootRef = useRef(false);
  useEffect(() => {
    if (initialBootRef.current) return;
    initialBootRef.current = true;
    const first = SAMPLE_TRACKS[0];
    void runBatchAnnotation({
      videoId: first.id,
      title: first.title,
      artist: first.artist,
      lrcText: first.lrcText,
      targetLanguage: prefs.targetLanguage,
    });
  }, [prefs.targetLanguage, runBatchAnnotation]);

  const handleUpdatePrefs = useCallback((partial: Partial<OverlayPreferences>) => {
    setPrefs((prev) => {
      const next = {
        ...prev,
        ...partial,
        position: partial.position ? { ...partial.position } : prev.position,
      };
      saveOverlayPreferences(next);
      return next;
    });
  }, []);

  const handleTargetLanguageChange = useCallback(
    (nextLang: string) => {
      handleUpdatePrefs({ targetLanguage: nextLang });
      liveBridgeRef.current?.setTargetLanguage(nextLang);
      if (mode === 'lrc' && currentRawLrc) {
        void runBatchAnnotation({
          videoId: currentVideoId,
          title: activeTrack?.title || activeSample?.title || titleInput,
          artist: activeTrack?.artist || activeSample?.artist || artistInput,
          lrcText: currentRawLrc,
          targetLanguage: nextLang,
        });
      }
    },
    [
      handleUpdatePrefs,
      mode,
      currentRawLrc,
      currentVideoId,
      activeTrack,
      activeSample,
      titleInput,
      artistInput,
      runBatchAnnotation,
    ]
  );

  const handleSelectSample = useCallback(
    (sample: SampleTrack) => {
      // Stop playback & clear uploaded media
      const el = getActiveMediaElement();
      if (el) el.pause();
      if (uploadedMedia) {
        URL.revokeObjectURL(uploadedMedia.url);
        setUploadedMedia(null);
      }

      setMode('lrc');
      setActiveSample(sample);
      setIsPlaying(false);
      setCurrentTimeMs(0);
      setDurationMs(sample.durationSec * 1000);
      setTitleInput(sample.youtubeStyleTitle);
      setArtistInput(sample.artist);
      setCurrentRawLrc(sample.lrcText);
      setCurrentVideoId(sample.id);
      setLrcResults([]);
      handleUpdatePrefs({ offsetMs: 0 });

      void runBatchAnnotation({
        videoId: sample.id,
        title: sample.title,
        artist: sample.artist,
        lrcText: sample.lrcText,
        targetLanguage: prefs.targetLanguage,
      });
    },
    [getActiveMediaElement, uploadedMedia, handleUpdatePrefs, runBatchAnnotation, prefs.targetLanguage]
  );

  const handleUploadLocalMedia = useCallback(
    (file: File) => {
      const el = getActiveMediaElement();
      if (el) el.pause();
      if (uploadedMedia) {
        URL.revokeObjectURL(uploadedMedia.url);
      }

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
      setCurrentVideoId(`local:${cleanName}`);
      notify(`Loaded ${file.name} — click Fetch LRC or switch to Live Audio`);
    },
    [getActiveMediaElement, uploadedMedia, notify]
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

      const { match, candidates } = await lookupLrclibTrack({
        trackName,
        artistName: artistName || undefined,
        duration: durationMs > 0 ? Math.round(durationMs / 1000) : undefined,
        query: cleaned.query,
      });

      setLrcResults(candidates);

      if (match?.syncedLyrics) {
        setCurrentRawLrc(match.syncedLyrics);
        setCurrentVideoId(`lrclib:${match.id}`);
        await runBatchAnnotation({
          videoId: `lrclib:${match.id}`,
          title: match.trackName,
          artist: match.artistName,
          lrcText: match.syncedLyrics,
          targetLanguage: prefs.targetLanguage,
        });
      } else if (candidates.length === 0) {
        setErrorMessage(
          'No synced lyrics found on LRCLIB for this query. Try simplifying the title or switch to Live Audio listening.'
        );
      } else {
        setErrorMessage(
          'Found matching tracks on LRCLIB, but the top result has no synced timestamps. Pick a synced result or switch to Live Audio.'
        );
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'LRCLIB search failed.');
    } finally {
      setIsSearchingLrc(false);
    }
  }, [titleInput, artistInput, durationMs, runBatchAnnotation, prefs.targetLanguage]);

  const handleSelectLrclibTrack = useCallback(
    (track: LrclibTrack) => {
      const lrc = track.syncedLyrics;
      if (!lrc) {
        setErrorMessage('This LRCLIB entry has plain text only. Pick a Synced LRC entry or use Live Audio.');
        return;
      }
      setCurrentRawLrc(lrc);
      setCurrentVideoId(`lrclib:${track.id}`);
      void runBatchAnnotation({
        videoId: `lrclib:${track.id}`,
        title: track.trackName,
        artist: track.artistName,
        lrcText: lrc,
        targetLanguage: prefs.targetLanguage,
      });
    },
    [runBatchAnnotation, prefs.targetLanguage]
  );

  const handleApplyCustomLrc = useCallback(
    (lrcText: string) => {
      const id = `custom:${Date.now()}`;
      setCurrentRawLrc(lrcText);
      setCurrentVideoId(id);
      void runBatchAnnotation({
        videoId: id,
        title: titleInput.trim() || 'Custom LRC Track',
        artist: artistInput.trim(),
        lrcText,
        targetLanguage: prefs.targetLanguage,
      });
    },
    [titleInput, artistInput, runBatchAnnotation, prefs.targetLanguage]
  );

  const handleTogglePlay = useCallback(async () => {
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
  }, [getActiveMediaElement]);

  const handleSeekToMs = useCallback(
    (ms: number) => {
      const el = getActiveMediaElement();
      const clampedMs = Math.max(0, Math.min(durationMs || ms, ms));
      if (el) {
        el.currentTime = clampedMs / 1000;
      }
      setCurrentTimeMs(clampedMs);
    },
    [getActiveMediaElement, durationMs]
  );

  const handleStartLive = useCallback(async () => {
    setErrorMessage(null);
    setMode('live');
    setActiveTab('studio');
    setOverlayVisible(true);
    setLiveLines([]);
    const mediaEl = liveSource === 'media-element' ? getActiveMediaElement() : null;
    await liveBridgeRef.current?.start(liveSource, prefs.targetLanguage, mediaEl);
  }, [liveSource, getActiveMediaElement, prefs.targetLanguage]);

  const handleStopLive = useCallback(() => {
    liveBridgeRef.current?.stop();
  }, []);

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
      title: 'Live Listening Session',
      artist: liveSource === 'microphone' ? 'Microphone Capture' : 'Player Audio Capture',
      source: 'live',
      detectedLanguage: liveMeta.detectedLanguage,
      pronunciationSystem: liveMeta.pronunciationSystem,
      targetLanguage: prefs.targetLanguage,
      lines: liveLines,
      cachedAt: Date.now(),
    };
  }, [mode, activeTrack, liveSource, liveMeta, prefs.targetLanguage, liveLines]);

  const overlayState = useMemo(
    () => ({
      mode,
      track: liveVirtualTrack,
      lines: overlayLines,
      currentTimeMs,
      interimText: mode === 'live' ? liveState.interimText : '',
      liveStatus: liveState.status,
      isLoading: mode === 'lrc' && (isAnnotating || isSearchingLrc),
      loadingLabel: loadingLabel || (isSearchingLrc ? 'Searching LRCLIB...' : undefined),
      error: mode === 'live' ? liveState.error : null,
      prefs,
    }),
    [
      mode,
      liveVirtualTrack,
      overlayLines,
      currentTimeMs,
      liveState.interimText,
      liveState.status,
      liveState.error,
      isAnnotating,
      isSearchingLrc,
      loadingLabel,
      prefs,
    ]
  );

  const overlayCallbacks = useMemo(
    () => ({
      onUpdatePrefs: handleUpdatePrefs,
      onTargetLanguageChange: handleTargetLanguageChange,
      onSeekToMs: mode === 'lrc' ? handleSeekToMs : undefined,
      onCopySuccess: notify,
      onClose: () => setOverlayVisible(false),
    }),
    [handleUpdatePrefs, handleTargetLanguageChange, mode, handleSeekToMs, notify]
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
                ['studio', 'Studio Preview'],
                ['transcript', 'Transcript & Cache'],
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
                uploadedMedia={uploadedMedia}
                audioUrl={sampleAudioUrl}
                audioRef={audioRef}
                videoRef={videoRef}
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
                onToggleMute={() => setIsMuted((m) => !m)}
                onToggleOverlayVisible={() => setOverlayVisible((v) => !v)}
                onResetOverlayPos={() => handleUpdatePrefs({ position: { x: 24, y: 24 } })}
                onSelectSample={handleSelectSample}
                onTimeUpdate={(ms) => setCurrentTimeMs(ms)}
                onLoadedMetadata={(dur) => {
                  if (Number.isFinite(dur) && dur > 0) setDurationMs(dur);
                }}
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
                  if (!currentRawLrc) return;
                  void runBatchAnnotation({
                    videoId: currentVideoId,
                    title: activeTrack?.title || titleInput,
                    artist: activeTrack?.artist || artistInput,
                    lrcText: currentRawLrc,
                    targetLanguage: prefs.targetLanguage,
                    forceRefresh: true,
                  });
                }}
                onUploadLocalMedia={handleUploadLocalMedia}
                onStartLive={() => void handleStartLive()}
                onStopLive={handleStopLive}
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
              handleUpdatePrefs({ targetLanguage: track.targetLanguage });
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
