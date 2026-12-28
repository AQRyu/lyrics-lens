import { useRef, useState } from 'react';
import {
  Eye,
  EyeOff,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
  Move,
  Music2,
  Link2,
  Loader2,
} from 'lucide-react';
import type { SampleTrack } from '../shared/types.ts';
import type { OverlayCallbacks, OverlayState } from '../shared/shadowOverlayRenderer.ts';
import { formatTimestamp } from '../shared/lrcParser.ts';
import { FloatingOverlayHost } from './FloatingOverlayHost.tsx';
import { YouTubeEmbedPlayer, type YouTubePlayerHandle } from './YouTubeEmbedPlayer.tsx';

export interface ActiveYouTubeVideo {
  videoId: string;
  playlistId?: string;
  loadKey: string;
  url: string;
  title: string;
  authorName: string;
}

interface MediaStageProps {
  activeSample: SampleTrack | null;
  activeYouTube: ActiveYouTubeVideo | null;
  youtubeUrlInput: string;
  onYoutubeUrlInputChange: (val: string) => void;
  onLoadYouTubeUrl: (url: string) => void;
  onYouTubeVideoChange?: (info: { videoId: string; title: string; author: string }) => void;
  isLoadingYouTube: boolean;
  uploadedMedia: { url: string; name: string; isVideo: boolean } | null;
  audioUrl: string | null;
  audioRef: React.RefObject<HTMLAudioElement | null>;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  ytPlayerRef: React.RefObject<YouTubePlayerHandle | null>;
  isPlaying: boolean;
  currentTimeMs: number;
  durationMs: number;
  isMuted: boolean;
  overlayVisible: boolean;
  overlayState: OverlayState;
  overlayCallbacks: OverlayCallbacks;
  samples: SampleTrack[];
  onTogglePlay: () => void;
  onSeekToMs: (ms: number) => void;
  onToggleMute: () => void;
  onToggleOverlayVisible: () => void;
  onResetOverlayPos: () => void;
  onSelectSample: (sample: SampleTrack) => void;
  onTimeUpdate: (ms: number) => void;
  onLoadedMetadata: (durationMs: number) => void;
  onPlayingChange: (playing: boolean) => void;
  onPlaybackRateChange?: (rate: number) => void;
  onEnded: () => void;
}

export function MediaStage({
  activeSample,
  activeYouTube,
  youtubeUrlInput,
  onYoutubeUrlInputChange,
  onLoadYouTubeUrl,
  onYouTubeVideoChange,
  isLoadingYouTube,
  uploadedMedia,
  audioUrl,
  audioRef,
  videoRef,
  ytPlayerRef,
  isPlaying,
  currentTimeMs,
  durationMs,
  isMuted,
  overlayVisible,
  overlayState,
  overlayCallbacks,
  samples,
  onTogglePlay,
  onSeekToMs,
  onToggleMute,
  onToggleOverlayVisible,
  onResetOverlayPos,
  onSelectSample,
  onTimeUpdate,
  onLoadedMetadata,
  onPlayingChange,
  onPlaybackRateChange,
  onEnded,
}: MediaStageProps) {
  const stageBoundsRef = useRef<HTMLDivElement | null>(null);
  const [imgFailed, setImgFailed] = useState<Record<string, boolean>>({});

  const progressPct = durationMs > 0 ? Math.min(100, (currentTimeMs / durationMs) * 100) : 0;

  const stageTitle = activeYouTube
    ? activeYouTube.title
    : uploadedMedia
      ? uploadedMedia.name
      : activeSample
        ? `${activeSample.nativeTitle} — ${activeSample.title}`
        : 'No media selected';

  const stageSubtitle = activeYouTube
    ? `YouTube · ${activeYouTube.authorName || activeYouTube.videoId}`
    : uploadedMedia
      ? 'Local uploaded media'
      : activeSample
        ? `${activeSample.artist} · ${activeSample.language} · ${activeSample.pronunciationSystem}`
        : '';

  return (
    <div className="flex flex-col">
      {/* YouTube URL Quick-Load Bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (youtubeUrlInput.trim()) onLoadYouTubeUrl(youtubeUrlInput.trim());
        }}
        className="mb-3 flex items-center gap-2 rounded-xl border border-white/[0.08] bg-[#11141B] p-2.5"
      >
        <Link2 className="ml-1.5 h-4 w-4 shrink-0 text-amber-400" />
        <input
          type="text"
          value={youtubeUrlInput}
          onChange={(e) => onYoutubeUrlInputChange(e.target.value)}
          placeholder="Paste any YouTube music video URL to test live lyrics overlay..."
          aria-label="YouTube video URL"
          className="h-8 flex-1 bg-transparent text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none"
        />
        <button
          type="submit"
          disabled={isLoadingYouTube || !youtubeUrlInput.trim()}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 text-xs font-semibold text-[#0B0D11] transition-colors hover:bg-amber-400 disabled:opacity-50 whitespace-nowrap shrink-0"
        >
          {isLoadingYouTube && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          Load YouTube Video
        </button>
      </form>

      {/* 16:9 Cinema Media Viewport with Floating Shadow DOM Overlay */}
      <div
        ref={stageBoundsRef}
        className="relative aspect-video w-full overflow-hidden rounded-xl border border-white/[0.08] bg-[#0F1218]"
      >
        {activeYouTube ? (
          <YouTubeEmbedPlayer
            ref={ytPlayerRef}
            videoId={activeYouTube.videoId}
            playlistId={activeYouTube.playlistId}
            loadKey={activeYouTube.loadKey}
            onTimeUpdate={onTimeUpdate}
            onDurationChange={onLoadedMetadata}
            onPlayingChange={onPlayingChange}
            onPlaybackRateChange={onPlaybackRateChange}
            onVideoChange={onYouTubeVideoChange}
          />
        ) : uploadedMedia?.isVideo ? (
          <video
            ref={videoRef}
            src={uploadedMedia.url}
            muted={isMuted}
            playsInline
            onTimeUpdate={(e) => onTimeUpdate(e.currentTarget.currentTime * 1000)}
            onLoadedMetadata={(e) => onLoadedMetadata(e.currentTarget.duration * 1000)}
            onRateChange={(e) => onPlaybackRateChange?.(e.currentTarget.playbackRate)}
            onEnded={onEnded}
            className="h-full w-full object-contain bg-black"
          />
        ) : (
          <>
            {activeSample && !imgFailed[activeSample.id] ? (
              <img
                src={activeSample.backdropUrl}
                alt={`${activeSample.title} music video frame`}
                referrerPolicy="no-referrer"
                onError={() => setImgFailed((prev) => ({ ...prev, [activeSample.id]: true }))}
                className={`h-full w-full object-cover transition-transform duration-700 ease-out ${
                  isPlaying ? 'scale-[1.03]' : 'scale-100'
                }`}
              />
            ) : (
              <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-[#141822] via-[#0F1218] to-[#0B0D11] text-slate-400">
                <Music2 className="mb-3 h-10 w-10 text-amber-400/70" />
                <p className="text-sm font-medium text-slate-300">{stageTitle}</p>
              </div>
            )}

            {/* Measured dark contrast scrim for clean readability */}
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#0B0D11]/90 via-[#0B0D11]/25 to-[#0B0D11]/40" />

            {/* Hidden Audio Element driving real playback clock & WAV audio */}
            <audio
              ref={audioRef}
              src={uploadedMedia ? uploadedMedia.url : (audioUrl ?? undefined)}
              muted={isMuted}
              onTimeUpdate={(e) => onTimeUpdate(e.currentTarget.currentTime * 1000)}
              onLoadedMetadata={(e) => onLoadedMetadata(e.currentTarget.duration * 1000)}
              onRateChange={(e) => onPlaybackRateChange?.(e.currentTarget.playbackRate)}
              onEnded={onEnded}
            />
          </>
        )}

        {/* Quiet bottom-left track title overlay on sample/local frames */}
        {!activeYouTube && (
          <div className="pointer-events-none absolute bottom-4 left-5 right-5 flex items-end justify-between gap-4">
            <div className="min-w-0">
              <h2 className="truncate font-display text-lg font-semibold tracking-tight text-white">
                {stageTitle}
              </h2>
              {stageSubtitle && (
                <p className="mt-0.5 truncate text-xs text-slate-300/80">{stageSubtitle}</p>
              )}
            </div>
            <span className="shrink-0 font-mono text-xs tabular-nums text-slate-300/85">
              {formatTimestamp(currentTimeMs)} / {formatTimestamp(durationMs)}
            </span>
          </div>
        )}

        {/* Real Shadow DOM Floating Synced Lyrics Overlay */}
        <FloatingOverlayHost
          state={overlayState}
          callbacks={overlayCallbacks}
          visible={overlayVisible}
          boundsRef={stageBoundsRef}
        />
      </div>

      {/* Studio Transport Controls */}
      <div className="mt-3 flex flex-col gap-3 rounded-xl border border-white/[0.08] bg-[#11141B] px-4 py-3.5">
        {/* Scrubbable Progress Track */}
        <div className="flex items-center gap-3">
          <span className="w-12 font-mono text-xs tabular-nums text-slate-400">
            {formatTimestamp(currentTimeMs)}
          </span>
          <input
            type="range"
            aria-label="Seek track position"
            min={0}
            max={Math.max(1000, durationMs)}
            step={100}
            value={Math.min(currentTimeMs, Math.max(1000, durationMs))}
            onChange={(e) => onSeekToMs(Number(e.target.value))}
            className="h-1.5 flex-1 cursor-pointer appearance-none rounded-full bg-white/10 accent-amber-500"
            style={{
              background: `linear-gradient(to right, #F59E0B ${progressPct}%, rgba(255,255,255,0.12) ${progressPct}%)`,
            }}
          />
          <span className="w-12 text-right font-mono text-xs tabular-nums text-slate-400">
            {formatTimestamp(durationMs)}
          </span>
        </div>

        {/* Playback & Overlay Placement Actions */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onTogglePlay}
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-amber-500 px-4 text-sm font-semibold text-[#0B0D11] transition-colors hover:bg-amber-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400 whitespace-nowrap shrink-0"
            >
              {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
              {isPlaying ? 'Pause' : 'Play'}
            </button>

            <button
              type="button"
              onClick={() => onSeekToMs(Math.max(0, currentTimeMs - 5000))}
              className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-3 text-xs font-medium text-slate-200 transition-colors hover:bg-white/[0.08] whitespace-nowrap shrink-0"
              title="Rewind 5 seconds"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              -5s
            </button>

            <button
              type="button"
              onClick={() => onSeekToMs(Math.min(durationMs, currentTimeMs + 5000))}
              className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-3 text-xs font-medium text-slate-200 transition-colors hover:bg-white/[0.08] whitespace-nowrap shrink-0"
              title="Forward 5 seconds"
            >
              <RotateCw className="h-3.5 w-3.5" />
              +5s
            </button>

            <button
              type="button"
              onClick={onToggleMute}
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-white/10 bg-white/[0.03] text-slate-200 transition-colors hover:bg-white/[0.08]"
              aria-label={isMuted ? 'Unmute audio' : 'Mute audio'}
              title={isMuted ? 'Unmute' : 'Mute'}
            >
              {isMuted ? <VolumeX className="h-4 w-4 text-slate-400" /> : <Volume2 className="h-4 w-4" />}
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onResetOverlayPos}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-3 text-xs font-medium text-slate-300 transition-colors hover:bg-white/[0.08] hover:text-white whitespace-nowrap shrink-0"
            >
              <Move className="h-3.5 w-3.5" />
              Reset Overlay Position
            </button>
            <button
              type="button"
              onClick={onToggleOverlayVisible}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-3 text-xs font-medium text-slate-300 transition-colors hover:bg-white/[0.08] hover:text-white whitespace-nowrap shrink-0"
            >
              {overlayVisible ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              {overlayVisible ? 'Hide Overlay' : 'Show Overlay'}
            </button>
          </div>
        </div>
      </div>

      {/* Built-in Multilingual Sample Selector */}
      <div className="mt-5">
        <div className="mb-3 flex items-baseline justify-between">
          <h3 className="font-display text-sm font-semibold text-slate-200">
            Multilingual Sample Sessions
          </h3>
          <span className="text-xs text-slate-400">
            Playable studio audio · Synced LRC · Live Gemini annotation
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {samples.map((sample) => {
            const selected = !activeYouTube && !uploadedMedia && activeSample?.id === sample.id;
            return (
              <button
                key={sample.id}
                type="button"
                onClick={() => onSelectSample(sample)}
                className={`group flex flex-col overflow-hidden rounded-xl border text-left transition-all duration-150 ${
                  selected
                    ? 'border-amber-500/60 bg-[#171B24]'
                    : 'border-white/[0.08] bg-[#11141B] hover:border-white/20 hover:bg-[#151923]'
                }`}
              >
                <div className="relative h-24 w-full overflow-hidden bg-[#0F1218]">
                  <img
                    src={sample.backdropUrl}
                    alt={sample.title}
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-[#11141B] via-transparent to-transparent" />
                </div>
                <div className="flex flex-col gap-1 px-3.5 py-3">
                  <div className="flex items-baseline justify-between gap-2">
                    <span
                      className={`truncate font-display text-sm font-semibold ${
                        selected ? 'text-amber-400' : 'text-slate-100'
                      }`}
                    >
                      {sample.nativeTitle}
                    </span>
                    <span className="shrink-0 font-mono text-[11px] tabular-nums text-slate-400">
                      00:{sample.durationSec}
                    </span>
                  </div>
                  <span className="truncate text-xs text-slate-300">{sample.title}</span>
                  <span className="mt-0.5 truncate text-[11.5px] text-slate-400">
                    {sample.language} · {sample.pronunciationSystem}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
