import { useEffect, useImperativeHandle, useRef, forwardRef } from 'react';

export interface YouTubePlayerHandle {
  play: () => void;
  pause: () => void;
  seekToMs: (ms: number) => void;
  setMuted: (muted: boolean) => void;
  setPlaybackRate: (rate: number) => void;
}

interface YouTubeEmbedPlayerProps {
  videoId: string;
  playlistId?: string;
  loadKey?: string;
  onTimeUpdate: (ms: number) => void;
  onDurationChange: (durationMs: number) => void;
  onPlayingChange: (playing: boolean) => void;
  onPlaybackRateChange?: (rate: number) => void;
  onVideoChange?: (info: { videoId: string; title: string; author: string }) => void;
}

interface YTPlayerInstance {
  playVideo: () => void;
  pauseVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead: boolean) => void;
  mute: () => void;
  unMute: () => void;
  setPlaybackRate?: (suggestedRate: number) => void;
  getPlaybackRate?: () => number;
  getCurrentTime: () => number;
  getDuration: () => number;
  getPlayerState: () => number;
  getVideoData?: () => { video_id?: string; title?: string; author?: string };
  destroy: () => void;
}

declare global {
  interface Window {
    YT?: {
      Player: new (
        element: HTMLElement | string,
        options: {
          host?: string;
          videoId: string;
          width?: string | number;
          height?: string | number;
          playerVars?: Record<string, string | number>;
          events?: {
            onReady?: (event: { target: YTPlayerInstance }) => void;
            onStateChange?: (event: { data: number; target: YTPlayerInstance }) => void;
            onPlaybackRateChange?: (event: { data: number; target: YTPlayerInstance }) => void;
          };
        }
      ) => YTPlayerInstance;
      PlayerState?: {
        ENDED: number;
        PLAYING: number;
        PAUSED: number;
      };
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

let ytApiPromise: Promise<void> | null = null;

function loadYouTubeIframeApi(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (window.YT?.Player) return Promise.resolve();
  if (ytApiPromise) return ytApiPromise;

  ytApiPromise = new Promise<void>((resolve) => {
    const prevCallback = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prevCallback?.();
      resolve();
    };
    const existing = document.querySelector('script[src="https://www.youtube.com/iframe_api"]');
    if (!existing) {
      const script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.async = true;
      document.head.appendChild(script);
    }
  });

  return ytApiPromise;
}

export const YouTubeEmbedPlayer = forwardRef<YouTubePlayerHandle, YouTubeEmbedPlayerProps>(
  function YouTubeEmbedPlayer(
    {
      videoId,
      playlistId,
      loadKey,
      onTimeUpdate,
      onDurationChange,
      onPlayingChange,
      onPlaybackRateChange,
      onVideoChange,
    },
    ref
  ) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const playerRef = useRef<YTPlayerInstance | null>(null);
    const pollTimerRef = useRef<number | null>(null);
    const lastReportedVideoIdRef = useRef<string>(videoId);

    const callbacksRef = useRef({
      onTimeUpdate,
      onDurationChange,
      onPlayingChange,
      onPlaybackRateChange,
      onVideoChange,
    });
    callbacksRef.current = {
      onTimeUpdate,
      onDurationChange,
      onPlayingChange,
      onPlaybackRateChange,
      onVideoChange,
    };

    useImperativeHandle(ref, () => ({
      play: () => playerRef.current?.playVideo(),
      pause: () => playerRef.current?.pauseVideo(),
      seekToMs: (ms: number) => {
        playerRef.current?.seekTo(Math.max(0, ms / 1000), true);
        callbacksRef.current.onTimeUpdate(Math.max(0, ms));
      },
      setMuted: (muted: boolean) => {
        if (muted) playerRef.current?.mute();
        else playerRef.current?.unMute();
      },
      setPlaybackRate: (rate: number) => {
        const clamped = Math.max(0.25, Math.min(2, rate));
        playerRef.current?.setPlaybackRate?.(clamped);
        callbacksRef.current.onPlaybackRateChange?.(clamped);
      },
    }));

    // Mount/remount ONLY when loadKey (explicit new URL load) changes — NOT when playlist advances internally
    const mountIdentity = loadKey || `${videoId}:${playlistId || ''}`;
    const initialVideoRef = useRef({ videoId, playlistId });
    initialVideoRef.current = { videoId, playlistId };

    useEffect(() => {
      let cancelled = false;
      const startVideoId = initialVideoRef.current.videoId;
      const startPlaylistId = initialVideoRef.current.playlistId;
      lastReportedVideoIdRef.current = startVideoId;

      const inspectActiveVideo = (target: YTPlayerInstance) => {
        try {
          const data = target.getVideoData?.();
          const currentId = data?.video_id?.trim();
          if (currentId && currentId !== lastReportedVideoIdRef.current) {
            lastReportedVideoIdRef.current = currentId;
            callbacksRef.current.onVideoChange?.({
              videoId: currentId,
              title: data?.title?.trim() || '',
              author: data?.author?.trim() || '',
            });
          }
        } catch {
          // Ignore transient YT iframe API read errors
        }
      };

      const mount = async () => {
        await loadYouTubeIframeApi();
        if (cancelled || !containerRef.current || !window.YT?.Player) return;

        containerRef.current.textContent = '';
        const target = document.createElement('div');
        target.style.width = '100%';
        target.style.height = '100%';
        containerRef.current.appendChild(target);

        const playerVars: Record<string, string | number> = {
          rel: 0,
          modestbranding: 1,
          playsinline: 1,
          enablejsapi: 1,
          origin: window.location.origin,
        };
        if (startPlaylistId) {
          playerVars.list = startPlaylistId;
          playerVars.listType = 'playlist';
        }

        const player = new window.YT.Player(target, {
          host: 'https://www.youtube-nocookie.com',
          videoId: startVideoId,
          width: '100%',
          height: '100%',
          playerVars,
          events: {
            onReady: (e) => {
              const dur = e.target.getDuration();
              if (Number.isFinite(dur) && dur > 0) {
                callbacksRef.current.onDurationChange(dur * 1000);
              }
              inspectActiveVideo(e.target);
            },
            onPlaybackRateChange: (e) => {
              if (Number.isFinite(e.data) && e.data > 0) {
                callbacksRef.current.onPlaybackRateChange?.(e.data);
              }
            },
            onStateChange: (e) => {
              inspectActiveVideo(e.target);
              const state = e.data;
              const playing = state === 1; // YT.PlayerState.PLAYING
              callbacksRef.current.onPlayingChange(playing);

              const dur = e.target.getDuration();
              if (Number.isFinite(dur) && dur > 0) {
                callbacksRef.current.onDurationChange(dur * 1000);
              }

              if (pollTimerRef.current) {
                window.clearInterval(pollTimerRef.current);
                pollTimerRef.current = null;
              }
              if (playing) {
                pollTimerRef.current = window.setInterval(() => {
                  inspectActiveVideo(e.target);
                  const t = e.target.getCurrentTime();
                  if (Number.isFinite(t)) {
                    callbacksRef.current.onTimeUpdate(t * 1000);
                  }
                }, 140);
              } else {
                const t = e.target.getCurrentTime();
                if (Number.isFinite(t)) {
                  callbacksRef.current.onTimeUpdate(t * 1000);
                }
              }
            },
          },
        });

        playerRef.current = player;
      };

      void mount();

      return () => {
        cancelled = true;
        if (pollTimerRef.current) {
          window.clearInterval(pollTimerRef.current);
          pollTimerRef.current = null;
        }
        try {
          playerRef.current?.destroy();
        } catch {
          // Ignore destroy errors
        }
        playerRef.current = null;
      };
    }, [mountIdentity]);

    return <div ref={containerRef} className="h-full w-full bg-black" />;
  }
);
