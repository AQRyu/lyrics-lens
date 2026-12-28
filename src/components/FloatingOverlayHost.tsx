import { useEffect, useRef } from 'react';
import {
  ShadowLyricsOverlay,
  type OverlayCallbacks,
  type OverlayState,
} from '../shared/shadowOverlayRenderer.ts';

interface FloatingOverlayHostProps {
  state: OverlayState;
  callbacks: OverlayCallbacks;
  visible?: boolean;
  boundsRef: React.RefObject<HTMLDivElement | null>;
}

/**
 * Mounts the exact same Shadow DOM frosted-glass overlay used by Chrome MV3 content.ts
 * directly inside the Web Preview Studio media stage so CSS encapsulation and interactions
 * can be verified live inside AI Studio.
 */
export function FloatingOverlayHost({
  state,
  callbacks,
  visible = true,
  boundsRef,
}: FloatingOverlayHostProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const overlayRef = useRef<ShadowLyricsOverlay | null>(null);
  const callbacksRef = useRef<OverlayCallbacks>(callbacks);
  callbacksRef.current = callbacks;

  useEffect(() => {
    const mountEl = mountRef.current;
    if (!mountEl) return;

    const overlay = new ShadowLyricsOverlay(
      mountEl,
      {
        onUpdatePrefs: (partial) => callbacksRef.current.onUpdatePrefs(partial),
        onTargetLanguageChange: (lang) => callbacksRef.current.onTargetLanguageChange(lang),
        onSeekToMs: (ms) => callbacksRef.current.onSeekToMs?.(ms),
        onSetPlaybackRate: (rate) => callbacksRef.current.onSetPlaybackRate?.(rate),
        onCopySuccess: (msg) => callbacksRef.current.onCopySuccess?.(msg),
        onLoadCurrentSong: () => callbacksRef.current.onLoadCurrentSong?.(),
        onRefreshSong: () => callbacksRef.current.onRefreshSong?.(),
        onSelectCandidate: (candidate) => callbacksRef.current.onSelectCandidate?.(candidate),
        onManualSearchLrclib: (query) =>
          callbacksRef.current.onManualSearchLrclib
            ? callbacksRef.current.onManualSearchLrclib(query)
            : Promise.resolve([]),
        onSaveCustomTimings: (lines, opts) =>
          callbacksRef.current.onSaveCustomTimings?.(lines, opts),
        onLookupWord: (params) => {
          if (!callbacksRef.current.onLookupWord) {
            return Promise.reject(new Error('Word lookup unavailable.'));
          }
          return callbacksRef.current.onLookupWord(params);
        },
        onAnnotateLine: (params) => {
          if (!callbacksRef.current.onAnnotateLine) {
            return Promise.reject(new Error('AI line annotation unavailable.'));
          }
          return callbacksRef.current.onAnnotateLine(params);
        },
        onToggleVisible: () => callbacksRef.current.onToggleVisible?.(),
        onStartLiveMode: () => callbacksRef.current.onStartLiveMode?.(),
        onTranscribeYouTubeVideo: () => callbacksRef.current.onTranscribeYouTubeVideo?.(),
        onClearDebugLogs: () => callbacksRef.current.onClearDebugLogs?.(),
        onClose: callbacksRef.current.onClose
          ? () => callbacksRef.current.onClose?.()
          : undefined,
      },
      {
        positionMode: 'absolute',
        boundsContainer: boundsRef.current,
      }
    );

    overlayRef.current = overlay;
    return () => {
      overlay.destroy();
      overlayRef.current = null;
    };
  }, [boundsRef]);

  useEffect(() => {
    overlayRef.current?.setVisible(visible);
  }, [visible]);

  useEffect(() => {
    overlayRef.current?.update(state);
  }, [state]);

  return <div ref={mountRef} className="pointer-events-auto" />;
}
