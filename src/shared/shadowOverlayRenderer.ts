import {
  DEFAULT_OVERLAY_PREFS,
  TARGET_LANGUAGES,
  type AnnotatedLine,
  type AnnotatedTrack,
  type LiveDebugLogEntry,
  type LiveSessionStatus,
  type LrclibTrack,
  type LyricTransitionStyle,
  type OverlayPreferences,
  type PipelineMode,
  type WordBreakdown,
} from './types.ts';
import {
  exportTranscript,
  findActiveLineIndex,
  formatTimestamp,
  type ExportFormat,
} from './lrcParser.ts';
import {
  formatPronunciationForStyle,
  generateLocalPinyinLine,
  romanizeJapaneseKanaLine,
  romanizeKoreanLine,
} from './localPronunciation.ts';
import {
  PRACTICE_SPEED_PRESETS,
  computeLoopBounds,
  formatPlaybackRate,
  shouldTriggerLoopRewind,
  stepPlaybackSpeed,
  type PracticeLoopBounds,
  type PracticeLoopRange,
} from './practiceLoop.ts';
import {
  analyzeTimingMismatch,
  computeTwoPointDriftWarp,
  type SyncAnchorPoint,
} from './timingSync.ts';
import {
  chooseLyricScrollOmega,
  stepCriticallyDampedSpring,
} from './smoothScroll.ts';

export interface OverlayState {
  mode: PipelineMode;
  track: AnnotatedTrack | null;
  lines: AnnotatedLine[];
  currentTimeMs: number;
  videoDurationSec?: number;
  playbackRate?: number;
  interimText: string;
  liveStatus: LiveSessionStatus;
  isLoading: boolean;
  loadingLabel?: string;
  error?: string | null;
  isSavedFromCache?: boolean;
  candidates?: LrclibTrack[];
  searchQueryHint?: string;
  noNativeMatchReason?: string;
  emptyPrompt?: string;
  emptyActionLabel?: string;
  debugLogs?: LiveDebugLogEntry[];
  prefs: OverlayPreferences;
}

export interface OverlayCallbacks {
  onUpdatePrefs: (partial: Partial<OverlayPreferences>) => void;
  onTargetLanguageChange: (language: string) => void;
  onSeekToMs?: (ms: number) => void;
  onSetPlaybackRate?: (rate: number) => void;
  onLoadCurrentSong?: () => void;
  onRefreshSong?: () => void;
  onSelectCandidate?: (candidate: LrclibTrack) => void;
  onManualSearchLrclib?: (query: string) => Promise<LrclibTrack[]>;
  onSaveCustomTimings?: (
    updatedLines: AnnotatedLine[],
    options?: { resetOffset?: boolean; reason?: 'tap-sync' | 'edit' | 'drift-sync' }
  ) => void;
  onLookupWord?: (params: { word: string; line: string }) => Promise<WordBreakdown>;
  onAnnotateLine?: (params: {
    line: string;
    previousLines: string[];
  }) => Promise<{ pronunciation: string; translation: string }>;
  onToggleVisible?: () => void;
  onClearDebugLogs?: () => void;
  onStartLiveMode?: () => void;
  onTranscribeYouTubeVideo?: () => void;
  onCopySuccess?: (message: string) => void;
  onClose?: () => void;
}

const SHADOW_STYLES = `
:host {
  all: initial;
  font-family: "DM Sans", "Noto Sans SC", "Noto Sans JP", "Noto Sans KR", -apple-system, BlinkMacSystemFont, sans-serif;
  color: #F1F3F7;
  box-sizing: border-box;
}

*, *::before, *::after {
  box-sizing: border-box;
}

.ll-overlay {
  position: var(--ll-position, fixed);
  top: 0;
  left: 0;
  width: min(620px, calc(100% - 28px));
  z-index: 2147483640;
  background: rgba(11, 13, 17, var(--ll-bg-alpha, 0.9));
  backdrop-filter: blur(22px) saturate(140%);
  -webkit-backdrop-filter: blur(22px) saturate(140%);
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 14px;
  box-shadow: 0 22px 54px rgba(0, 0, 0, 0.62), 0 1px 0 rgba(255, 255, 255, 0.06) inset;
  color: #F1F3F7;
  user-select: none;
  overflow: hidden;
  transition: box-shadow 180ms cubic-bezier(0.16, 1, 0.3, 1), opacity 180ms ease;
  will-change: transform;
}

.ll-overlay.ll-collapsed {
  width: min(460px, calc(100% - 28px));
}

.ll-overlay.ll-subtitle-mode {
  top: auto;
  bottom: 22px;
  left: 50%;
  width: min(820px, calc(100% - 36px));
  transform: translate3d(-50%, 0, 0) !important;
  border-radius: 14px;
}

.ll-overlay.ll-subtitle-mode .ll-header {
  padding: 6px 12px;
  cursor: default;
}

.ll-overlay.ll-subtitle-mode .ll-collapsed-preview {
  padding: 12px 18px 14px;
  text-align: center;
}

.ll-overlay.ll-subtitle-mode .ll-original {
  font-size: calc(20px * var(--ll-font-scale, 1));
}

.ll-overlay.ll-subtitle-mode .ll-pronunciation {
  font-size: calc(14px * var(--ll-font-scale, 1));
}

.ll-overlay.ll-subtitle-mode .ll-translation {
  font-size: calc(15px * var(--ll-font-scale, 1));
}

.ll-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  cursor: grab;
  background: rgba(18, 21, 28, 0.68);
}

.ll-header:active {
  cursor: grabbing;
}

.ll-brand-group {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.ll-grip {
  display: inline-flex;
  flex-direction: column;
  gap: 2px;
  opacity: 0.45;
  flex-shrink: 0;
}

.ll-grip span {
  display: block;
  width: 10px;
  height: 1.5px;
  background: #CBD5E1;
  border-radius: 1px;
}

.ll-title-wrap {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}

.ll-wordmark {
  font-family: "Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, sans-serif;
  font-size: 13px;
  font-weight: 700;
  letter-spacing: -0.01em;
  color: #F8FAFC;
  white-space: nowrap;
  flex-shrink: 0;
}

.ll-meta-inline {
  font-size: 11.5px;
  color: #94A0B8;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ll-header-actions {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}

.ll-icon-btn {
  appearance: none;
  border: 1px solid rgba(255, 255, 255, 0.1);
  background: rgba(255, 255, 255, 0.04);
  color: #CBD5E1;
  font-family: inherit;
  font-size: 11px;
  font-weight: 500;
  height: 27px;
  padding: 0 8px;
  border-radius: 7px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  white-space: nowrap;
  transition: background 150ms ease, color 150ms ease, border-color 150ms ease;
}

.ll-icon-btn:hover {
  background: rgba(255, 255, 255, 0.11);
  color: #FFFFFF;
  border-color: rgba(255, 255, 255, 0.2);
}

.ll-icon-btn[data-active="true"] {
  background: rgba(245, 158, 11, 0.18);
  color: #FBBF24;
  border-color: rgba(245, 158, 11, 0.42);
}

.ll-icon-btn:focus-visible {
  outline: 2px solid #F59E0B;
  outline-offset: 1px;
}

.ll-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px 14px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.07);
  background: rgba(11, 13, 17, 0.45);
}

.ll-toggle-group {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 2px;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(255, 255, 255, 0.07);
  border-radius: 8px;
}

.ll-toggle-btn {
  appearance: none;
  border: none;
  background: transparent;
  color: #8E96A8;
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 500;
  padding: 4px 9px;
  border-radius: 6px;
  cursor: pointer;
  white-space: nowrap;
  transition: background 150ms ease, color 150ms ease;
}

.ll-toggle-btn:hover {
  color: #E2E8F0;
}

.ll-toggle-btn[data-active="true"] {
  background: rgba(245, 158, 11, 0.18);
  color: #FBBF24;
}

.ll-right-controls {
  display: flex;
  align-items: center;
  gap: 6px;
}

.ll-select {
  appearance: none;
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid rgba(255, 255, 255, 0.11);
  color: #E2E8F0;
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 500;
  padding: 4px 22px 4px 8px;
  border-radius: 7px;
  cursor: pointer;
  background-image: linear-gradient(45deg, transparent 50%, #94A0B8 50%), linear-gradient(135deg, #94A0B8 50%, transparent 50%);
  background-position: calc(100% - 11px) 50%, calc(100% - 7px) 50%;
  background-size: 4px 4px, 4px 4px;
  background-repeat: no-repeat;
}

.ll-select option {
  background: #12151C;
  color: #F1F3F7;
}

.ll-offset-group {
  display: flex;
  align-items: center;
  gap: 2px;
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 7px;
  padding: 2px;
}

.ll-offset-btn {
  appearance: none;
  border: none;
  background: transparent;
  color: #CBD5E1;
  font-family: "JetBrains Mono", ui-monospace, monospace;
  font-size: 11px;
  padding: 3px 6px;
  border-radius: 5px;
  cursor: pointer;
  white-space: nowrap;
}

.ll-offset-btn:hover {
  background: rgba(255, 255, 255, 0.1);
  color: #FFFFFF;
}

.ll-offset-val {
  font-family: "JetBrains Mono", ui-monospace, monospace;
  font-variant-numeric: tabular-nums;
  font-size: 11px;
  color: #FBBF24;
  padding: 0 5px;
  min-width: 46px;
  text-align: center;
  cursor: pointer;
  background: transparent;
  border: none;
}

/* Inline Match Switcher Drawer */
.ll-drawer {
  background: rgba(16, 19, 27, 0.96);
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ll-drawer-search {
  display: flex;
  gap: 6px;
}

.ll-drawer-input {
  flex: 1;
  min-width: 0;
  height: 32px;
  padding: 0 10px;
  border-radius: 7px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: #0B0D11;
  color: #F1F3F7;
  font-family: inherit;
  font-size: 12px;
  outline: none;
  user-select: text;
}

.ll-drawer-input:focus {
  border-color: rgba(245, 158, 11, 0.65);
}

.ll-btn-primary {
  appearance: none;
  border: none;
  background: #F59E0B;
  color: #0B0D11;
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  height: 32px;
  padding: 0 12px;
  border-radius: 7px;
  cursor: pointer;
  white-space: nowrap;
  transition: background 150ms ease;
}

.ll-btn-primary:hover {
  background: #FBBF24;
}

.ll-btn-secondary {
  appearance: none;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.05);
  color: #E2E8F0;
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  height: 32px;
  padding: 0 12px;
  border-radius: 7px;
  cursor: pointer;
  white-space: nowrap;
  transition: background 150ms ease, border-color 150ms ease;
}

.ll-btn-secondary:hover {
  background: rgba(255, 255, 255, 0.11);
  border-color: rgba(255, 255, 255, 0.25);
}

.ll-match-list {
  max-height: 196px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ll-match-list::-webkit-scrollbar {
  width: 5px;
}

.ll-match-list::-webkit-scrollbar-thumb {
  background: rgba(255, 255, 255, 0.14);
  border-radius: 999px;
}

.ll-match-item {
  appearance: none;
  width: 100%;
  text-align: left;
  border: 1px solid rgba(255, 255, 255, 0.07);
  background: rgba(255, 255, 255, 0.025);
  border-radius: 8px;
  padding: 8px 10px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 3px;
  transition: background 150ms ease, border-color 150ms ease;
}

.ll-match-item:hover {
  background: rgba(245, 158, 11, 0.1);
  border-color: rgba(245, 158, 11, 0.35);
}

.ll-match-item[data-current="true"] {
  background: rgba(245, 158, 11, 0.12);
  border-color: rgba(245, 158, 11, 0.48);
}

.ll-match-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.ll-match-title {
  font-size: 12.5px;
  font-weight: 600;
  color: #F8FAFC;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ll-match-meta {
  font-family: "JetBrains Mono", ui-monospace, monospace;
  font-variant-numeric: tabular-nums;
  font-size: 10.5px;
  color: #94A0B8;
  white-space: nowrap;
  flex-shrink: 0;
}

.ll-match-meta-synced {
  color: #FBBF24;
}

.ll-match-preview {
  font-size: 11.5px;
  color: #94A0B8;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ll-body {
  max-height: 276px;
  overflow-y: auto;
  padding: 0 16px;
  scroll-behavior: auto;
  position: relative;
}

.ll-lines-track {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-top: var(--ll-track-pad-top, 84px);
  padding-bottom: var(--ll-track-pad-bottom, 148px);
  will-change: transform;
}

.ll-body::-webkit-scrollbar {
  width: 5px;
}

.ll-body::-webkit-scrollbar-thumb {
  background: rgba(255, 255, 255, 0.14);
  border-radius: 999px;
}

.ll-collapsed-preview {
  padding: 12px 16px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.ll-line {
  padding: 10px 12px;
  border-radius: 10px;
  transition:
    transform 440ms cubic-bezier(0.22, 1, 0.36, 1),
    opacity 380ms cubic-bezier(0.22, 1, 0.36, 1),
    background-color 360ms ease,
    box-shadow 360ms ease;
  opacity: 0.42;
  transform: scale(0.92);
  transform-origin: left center;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.ll-line.ll-clickable {
  cursor: pointer;
}

.ll-line.ll-clickable:hover {
  opacity: 0.86;
  background: rgba(255, 255, 255, 0.05);
}

.ll-line.ll-near {
  opacity: 0.66;
  transform: scale(0.96);
}

.ll-line.ll-active {
  opacity: 1;
  transform: scale(1);
  background: rgba(245, 158, 11, 0.1);
  box-shadow: 0 0 0 1px rgba(245, 158, 11, 0.24) inset;
}

.ll-line-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
}

.ll-line-right {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.ll-original {
  font-size: calc(18.5px * var(--ll-font-scale, 1));
  line-height: 1.42;
  font-weight: 600;
  letter-spacing: 0.008em;
  color: #E2E8F0;
  user-select: text;
  transition: color 340ms ease;
}

.ll-line.ll-active .ll-original {
  color: #FBBF24;
}

.ll-time-seek {
  font-family: "JetBrains Mono", ui-monospace, monospace;
  font-variant-numeric: tabular-nums;
  font-size: 11px;
  color: #7D879C;
  white-space: nowrap;
  flex-shrink: 0;
}

.ll-line.ll-active .ll-time-seek {
  color: rgba(251, 191, 36, 0.88);
}

.ll-sync-btn {
  appearance: none;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(11, 13, 17, 0.65);
  color: #CBD5E1;
  font-family: inherit;
  font-size: 10.5px;
  font-weight: 600;
  padding: 2px 7px;
  border-radius: 5px;
  cursor: pointer;
  white-space: nowrap;
  opacity: 0;
  transition: opacity 150ms ease, background 150ms ease, color 150ms ease, border-color 150ms ease;
}

.ll-line:hover .ll-sync-btn,
.ll-line:focus-within .ll-sync-btn,
.ll-line.ll-active .ll-sync-btn {
  opacity: 1;
}

.ll-sync-btn:hover {
  background: rgba(245, 158, 11, 0.22);
  border-color: rgba(245, 158, 11, 0.55);
  color: #FBBF24;
}

.ll-line.ll-in-loop {
  border-left: 2px solid rgba(245, 158, 11, 0.62);
  padding-left: 11px;
  background: rgba(245, 158, 11, 0.06);
}

.ll-overlay.ll-calm-highlight .ll-line.ll-in-loop {
  border-left-color: rgba(56, 189, 248, 0.65);
  background: rgba(56, 189, 248, 0.06);
}

.ll-loop-btn[data-active="true"] {
  opacity: 1 !important;
  color: #FBBF24;
  border-color: rgba(245, 158, 11, 0.48);
  background: rgba(245, 158, 11, 0.16);
}

.ll-overlay.ll-calm-highlight .ll-loop-btn[data-active="true"] {
  color: #7DD3FC;
  border-color: rgba(56, 189, 248, 0.45);
  background: rgba(56, 189, 248, 0.14);
}

.ll-pronunciation {
  font-size: calc(13.5px * var(--ll-font-scale, 1));
  line-height: 1.45;
  font-weight: 450;
  color: #CBD5E1;
  letter-spacing: 0.015em;
  user-select: text;
  transition: color 340ms ease;
}

.ll-line.ll-active .ll-pronunciation {
  color: #FDE68A;
}

.ll-translation {
  font-size: calc(14px * var(--ll-font-scale, 1));
  line-height: 1.45;
  font-weight: 450;
  color: #94A0B8;
  user-select: text;
  transition: color 340ms ease;
}

.ll-line.ll-active .ll-translation {
  color: #F8FAFC;
}

.ll-interim {
  margin-top: 8px;
  padding: 10px 12px;
  border-radius: 10px;
  background: rgba(245, 158, 11, 0.08);
  border: 1px dashed rgba(245, 158, 11, 0.35);
}

.ll-interim-label {
  font-size: 11px;
  color: #FBBF24;
  margin-bottom: 3px;
  font-weight: 600;
}

.ll-interim-text {
  font-size: 16px;
  color: #F8FAFC;
  line-height: 1.4;
}

.ll-empty, .ll-error {
  padding: 22px 14px;
  text-align: center;
  color: #94A0B8;
  font-size: 13px;
  line-height: 1.55;
}

.ll-error {
  color: #FCA5A5;
}

.ll-empty-actions {
  margin-top: 14px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 8px;
}

.ll-notice-banner {
  font-size: 11.5px;
  color: #FDE68A;
  padding: 7px 10px;
  margin: 12px 0 6px;
  border-radius: 8px;
  background: rgba(245, 158, 11, 0.1);
  border: 1px solid rgba(245, 158, 11, 0.24);
  line-height: 1.45;
}

.ll-skeleton {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px 4px 18px;
}

.ll-skel-row {
  height: 52px;
  border-radius: 9px;
  background: linear-gradient(90deg, rgba(255,255,255,0.04) 25%, rgba(255,255,255,0.09) 50%, rgba(255,255,255,0.04) 75%);
  background-size: 200% 100%;
  animation: ll-shimmer 1.3s infinite linear;
}

@keyframes ll-shimmer {
  0% { background-position: 200% 0; }
  100% { background-position: -200% 0; }
}

.ll-export-menu {
  position: absolute;
  top: 44px;
  right: 12px;
  z-index: 20;
  background: #141821;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 9px;
  padding: 4px;
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.65);
  display: flex;
  flex-direction: column;
  min-width: 164px;
}

.ll-export-item {
  appearance: none;
  border: none;
  background: transparent;
  color: #E2E8F0;
  font-family: inherit;
  font-size: 12px;
  text-align: left;
  padding: 7px 10px;
  border-radius: 6px;
  cursor: pointer;
}

.ll-export-item:hover {
  background: rgba(245, 158, 11, 0.16);
  color: #FBBF24;
}

.ll-footer-hint {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 6px 14px;
  border-top: 1px solid rgba(255, 255, 255, 0.06);
  font-size: 11px;
  color: #7D879C;
  background: rgba(11, 13, 17, 0.5);
}

.ll-footer-status {
  color: #FBBF24;
}

.ll-footer-hover {
  color: #CBD5E1;
}

.ll-display-hint {
  flex-basis: 100%;
  font-size: 10.5px;
  color: #8E96A8;
  line-height: 1.35;
  padding-top: 2px;
  border-top: 1px solid rgba(255, 255, 255, 0.06);
}

.ll-collapsed-preview .ll-original {
  font-size: calc(16.5px * var(--ll-font-scale, 1));
}

.ll-collapsed-preview .ll-pronunciation {
  font-size: calc(12.5px * var(--ll-font-scale, 1));
}

.ll-collapsed-preview .ll-translation {
  font-size: calc(13px * var(--ll-font-scale, 1));
}

.ll-display-panel {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 14px;
  padding: 9px 14px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  background: rgba(15, 18, 24, 0.9);
  font-size: 11.5px;
  color: #CBD5E1;
}

.ll-sync-panel {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 14px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  background: rgba(15, 18, 24, 0.9);
  font-size: 11.5px;
  color: #CBD5E1;
}

.ll-sync-panel-left {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.ll-sync-panel-hint {
  font-size: 10.5px;
  color: #8E96A8;
}

.ll-slider-group {
  display: flex;
  align-items: center;
  gap: 8px;
}

.ll-slider-group input[type="range"] {
  width: 96px;
  accent-color: #F59E0B;
  cursor: pointer;
}

.ll-slider-val {
  font-family: "JetBrains Mono", ui-monospace, monospace;
  font-size: 11px;
  color: #FBBF24;
  min-width: 34px;
}

.ll-style-group {
  display: flex;
  align-items: center;
  gap: 8px;
}

.ll-seg-group {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: 7px;
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid rgba(255, 255, 255, 0.1);
  gap: 2px;
}

.ll-seg-btn {
  appearance: none;
  border: none;
  background: transparent;
  color: #94A0B8;
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  padding: 3px 9px;
  border-radius: 5px;
  cursor: pointer;
  transition: background 140ms ease, color 140ms ease;
}

.ll-seg-btn:hover {
  color: #E2E8F0;
}

.ll-seg-btn[data-active="true"] {
  background: rgba(245, 158, 11, 0.22);
  color: #FBBF24;
  box-shadow: 0 0 0 1px rgba(245, 158, 11, 0.42) inset;
}

/* Optional Karaoke Sing-Along Mode (sweeps Pronunciation when shown, or Original lyrics when Pronunciation is off/empty) */
.ll-karaoke-mode .ll-pronunciation {
  letter-spacing: 0.03em;
  word-spacing: 0.14em;
  font-weight: 500;
}

.ll-karaoke-mode .ll-line.ll-active .ll-karaoke-target,
.ll-karaoke-mode .ll-collapsed-preview .ll-karaoke-target,
.ll-karaoke-mode .ll-focus-current .ll-karaoke-target {
  width: fit-content;
  max-width: 100%;
  color: #FDE68A;
  background-image: linear-gradient(
    90deg,
    #FBBF24 0%,
    #FDE68A var(--ll-karaoke-pct, 100%),
    rgba(226, 232, 240, 0.45) var(--ll-karaoke-pct, 100%),
    rgba(226, 232, 240, 0.45) 100%
  );
  -webkit-background-clip: text;
  background-clip: text;
  -webkit-text-fill-color: transparent;
}

.ll-overlay.ll-calm-highlight.ll-karaoke-mode .ll-line.ll-active .ll-karaoke-target,
.ll-overlay.ll-calm-highlight.ll-karaoke-mode .ll-collapsed-preview .ll-karaoke-target,
.ll-overlay.ll-calm-highlight.ll-karaoke-mode .ll-focus-current .ll-karaoke-target {
  color: #F8FAFC;
  background-image: linear-gradient(
    90deg,
    #F8FAFC 0%,
    #FDE68A var(--ll-karaoke-pct, 100%),
    rgba(203, 213, 225, 0.38) var(--ll-karaoke-pct, 100%),
    rgba(203, 213, 225, 0.38) 100%
  );
}

/* Smooth Glide Mode: zero layout reflow, gentle GPU easing, soft edge vignette */
.ll-overlay.ll-transition-glide .ll-body {
  scroll-behavior: auto;
  padding: 0 16px;
  -webkit-mask-image: linear-gradient(to bottom, transparent 0%, #000 14%, #000 84%, transparent 100%);
  mask-image: linear-gradient(to bottom, transparent 0%, #000 14%, #000 84%, transparent 100%);
}

.ll-overlay.ll-transition-glide .ll-line {
  opacity: 0.28;
  transform: scale(0.965);
  transform-origin: left center;
  transition:
    transform 440ms cubic-bezier(0.22, 1, 0.36, 1),
    opacity 380ms cubic-bezier(0.22, 1, 0.36, 1),
    background-color 360ms ease,
    box-shadow 360ms ease;
}

.ll-overlay.ll-transition-glide .ll-line.ll-clickable:hover {
  opacity: 0.82;
}

.ll-overlay.ll-transition-glide .ll-line.ll-near {
  opacity: 0.56;
  transform: scale(0.985);
}

.ll-overlay.ll-transition-glide .ll-line.ll-active {
  opacity: 1;
  transform: scale(1);
}

/* Constant font size & weight in Smooth Glide eliminates vertical rewrap jitter */
.ll-overlay.ll-transition-glide .ll-original,
.ll-overlay.ll-transition-glide .ll-line.ll-active .ll-original {
  font-size: calc(18px * var(--ll-font-scale, 1));
  font-weight: 600;
  letter-spacing: 0.005em;
  transition: color 340ms ease;
}

.ll-overlay.ll-transition-glide .ll-pronunciation,
.ll-overlay.ll-transition-glide .ll-line.ll-active .ll-pronunciation {
  font-size: calc(13.5px * var(--ll-font-scale, 1));
  font-weight: 450;
  transition: color 340ms ease;
}

.ll-overlay.ll-transition-glide .ll-translation,
.ll-overlay.ll-transition-glide .ll-line.ll-active .ll-translation {
  font-size: calc(14px * var(--ll-font-scale, 1));
  font-weight: 450;
  transition: color 340ms ease;
}

/* Calm / Low-Glare Highlight Mode */
.ll-overlay.ll-calm-highlight .ll-line.ll-active {
  background: rgba(255, 255, 255, 0.048);
  box-shadow: inset 2.5px 0 0 rgba(251, 191, 36, 0.72);
}

.ll-overlay.ll-calm-highlight .ll-line.ll-active .ll-original {
  color: #F8FAFC;
}

.ll-overlay.ll-calm-highlight .ll-line.ll-active .ll-pronunciation {
  color: #E2E8F0;
}

.ll-overlay.ll-calm-highlight .ll-line.ll-active .ll-translation {
  color: #CBD5E1;
}

.ll-overlay.ll-calm-highlight .ll-line.ll-active .ll-time-seek {
  color: rgba(226, 232, 240, 0.62);
}

/* Focus Stage Mode: 2-line fixed anchor (Current + Up Next, smooth vertical slide-in) */
@keyframes ll-soft-crossfade {
  from {
    opacity: 0;
    transform: translate3d(0, 14px, 0);
  }
  to {
    opacity: 1;
    transform: translate3d(0, 0, 0);
  }
}

.ll-overlay.ll-transition-focus .ll-body {
  max-height: none;
  overflow: visible;
  padding: 14px 16px 16px;
}

.ll-focus-stage {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.ll-focus-current {
  padding: 12px 14px;
  border-radius: 10px;
  min-height: 76px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 4px;
  background: rgba(245, 158, 11, 0.09);
  box-shadow: 0 0 0 1px rgba(245, 158, 11, 0.24) inset;
}

.ll-overlay.ll-calm-highlight .ll-focus-current {
  background: rgba(255, 255, 255, 0.048);
  box-shadow: inset 2.5px 0 0 rgba(251, 191, 36, 0.72);
}

.ll-focus-current-inner,
.ll-focus-next-inner {
  display: flex;
  flex-direction: column;
  gap: 4px;
  animation: ll-soft-crossfade 420ms cubic-bezier(0.22, 1, 0.36, 1) both;
}

.ll-focus-current .ll-original {
  font-size: calc(19.5px * var(--ll-font-scale, 1));
  font-weight: 700;
  color: #FBBF24;
  letter-spacing: 0.008em;
}

.ll-overlay.ll-calm-highlight .ll-focus-current .ll-original {
  color: #F8FAFC;
}

.ll-focus-current .ll-pronunciation {
  font-size: calc(14px * var(--ll-font-scale, 1));
  color: #FDE68A;
}

.ll-overlay.ll-calm-highlight .ll-focus-current .ll-pronunciation {
  color: #E2E8F0;
}

.ll-focus-current .ll-translation {
  font-size: calc(14.5px * var(--ll-font-scale, 1));
  color: #F8FAFC;
  font-weight: 500;
}

.ll-overlay.ll-calm-highlight .ll-focus-current .ll-translation {
  color: #CBD5E1;
}

.ll-focus-current:hover .ll-sync-btn,
.ll-focus-current:focus-within .ll-sync-btn {
  opacity: 1;
}

.ll-focus-divider {
  height: 1px;
  background: rgba(255, 255, 255, 0.07);
  margin: 0 2px;
}

.ll-focus-next {
  padding: 8px 14px;
  border-radius: 9px;
  min-height: 52px;
  opacity: 0.5;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 3px;
  transition: opacity 220ms ease, background-color 200ms ease;
}

.ll-focus-next.ll-clickable {
  cursor: pointer;
}

.ll-focus-next.ll-clickable:hover {
  opacity: 0.88;
  background: rgba(255, 255, 255, 0.04);
}

.ll-focus-tag-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ll-focus-tag {
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #7D879C;
}

.ll-focus-next .ll-original {
  font-size: calc(15px * var(--ll-font-scale, 1));
  font-weight: 500;
  color: #E2E8F0;
}

.ll-focus-next .ll-pronunciation {
  font-size: calc(12.5px * var(--ll-font-scale, 1));
  color: #94A0B8;
}

.ll-focus-next .ll-translation {
  font-size: calc(12.5px * var(--ll-font-scale, 1));
  color: #7D879C;
}

/* Crossfade Bar / Collapsed Preview */
.ll-bar-current {
  display: flex;
  flex-direction: column;
  gap: 3px;
  animation: ll-soft-crossfade 400ms cubic-bezier(0.22, 1, 0.36, 1) both;
}

.ll-bar-current .ll-original {
  color: #FBBF24;
  font-weight: 700;
}

.ll-overlay.ll-calm-highlight .ll-bar-current .ll-original {
  color: #F8FAFC;
}

.ll-bar-current .ll-pronunciation {
  color: #FDE68A;
}

.ll-overlay.ll-calm-highlight .ll-bar-current .ll-pronunciation {
  color: #E2E8F0;
}

.ll-bar-current .ll-translation {
  color: #F8FAFC;
}

.ll-overlay.ll-calm-highlight .ll-bar-current .ll-translation {
  color: #CBD5E1;
}

.ll-bar-next {
  margin-top: 7px;
  padding-top: 6px;
  border-top: 1px solid rgba(255, 255, 255, 0.07);
  font-size: calc(12.5px * var(--ll-font-scale, 1));
  color: rgba(203, 213, 225, 0.56);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: color 180ms ease;
}

.ll-bar-next.ll-clickable {
  cursor: pointer;
}

.ll-bar-next.ll-clickable:hover {
  color: rgba(248, 250, 252, 0.92);
}

.ll-bar-next-label {
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: #7D879C;
  margin-right: 6px;
}

@media (prefers-reduced-motion: reduce) {
  .ll-karaoke-mode .ll-line.ll-active .ll-karaoke-target,
  .ll-karaoke-mode .ll-collapsed-preview .ll-karaoke-target,
  .ll-karaoke-mode .ll-focus-current .ll-karaoke-target {
    background-image: none;
    -webkit-text-fill-color: #FDE68A;
    color: #FDE68A;
  }

  .ll-focus-current-inner,
  .ll-bar-current {
    animation: none;
  }

  .ll-overlay.ll-transition-glide .ll-line {
    transition: opacity 160ms ease, background-color 160ms ease;
    transform: none !important;
  }
}

.ll-tap-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 14px;
  border-bottom: 1px solid rgba(245, 158, 11, 0.32);
  background: rgba(245, 158, 11, 0.14);
  font-size: 11.5px;
  color: #FDE68A;
}

.ll-tap-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.ll-line.ll-tap-cursor {
  border-color: rgba(245, 158, 11, 0.72) !important;
  background: rgba(245, 158, 11, 0.16) !important;
  opacity: 1 !important;
}

.ll-word-token {
  display: inline;
  cursor: pointer;
  border-radius: 3px;
  padding: 0 1px;
  transition: background 120ms ease, color 120ms ease;
}

.ll-word-token:hover {
  background: rgba(245, 158, 11, 0.24);
  color: #FDE68A;
  -webkit-text-fill-color: #FDE68A;
  text-decoration: underline dotted rgba(251, 191, 36, 0.65);
  text-underline-offset: 3px;
}

.ll-word-popover {
  padding: 10px 14px;
  border-bottom: 1px solid rgba(245, 158, 11, 0.28);
  background: rgba(16, 19, 27, 0.96);
  font-size: 12px;
  line-height: 1.45;
}

.ll-word-pop-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 4px;
}

.ll-word-pop-term {
  font-size: 15px;
  font-weight: 700;
  color: #FBBF24;
}

.ll-word-pop-reading {
  font-size: 12.5px;
  color: #93C5FD;
  margin-left: 8px;
}

.ll-word-pop-pos {
  font-size: 10.5px;
  color: #94A3B8;
  margin-left: 6px;
}

.ll-word-pop-body {
  color: #E2E8F0;
}

.ll-word-pop-note {
  color: #94A3B8;
  font-size: 11px;
  margin-top: 3px;
}

.ll-logs-drawer {
  border-top: 1px solid rgba(255, 255, 255, 0.1);
  background: rgba(7, 9, 13, 0.96);
  max-height: 185px;
  display: flex;
  flex-direction: column;
}

.ll-logs-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 12px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.07);
  font-size: 11px;
  color: #94A3B8;
}

.ll-logs-title {
  font-family: "JetBrains Mono", ui-monospace, monospace;
  font-weight: 600;
  color: #CBD5E1;
}

.ll-logs-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.ll-logs-list {
  overflow-y: auto;
  padding: 6px 10px 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-family: "JetBrains Mono", ui-monospace, monospace;
  font-size: 10.5px;
  line-height: 1.4;
  user-select: text;
}

.ll-log-row {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  word-break: break-word;
}

.ll-log-ts {
  color: #64748B;
  flex-shrink: 0;
}

.ll-log-stage {
  font-weight: 700;
  text-transform: uppercase;
  flex-shrink: 0;
  min-width: 44px;
}

.ll-log-stage-audio { color: #38BDF8; }
.ll-log-stage-gemini { color: #C084FC; }
.ll-log-stage-lrc { color: #FBBF24; }
.ll-log-stage-sync { color: #34D399; }

.ll-log-msg-info { color: #CBD5E1; }
.ll-log-msg-success { color: #6EE7B7; }
.ll-log-msg-warn { color: #FCD34D; }
.ll-log-msg-error { color: #FCA5A5; }

.ll-log-detail {
  color: #64748B;
  margin-left: 4px;
}

/* Auto-hide chrome until hover */
.ll-autohide-handle {
  display: none;
  align-items: center;
  justify-content: center;
  height: 12px;
  cursor: grab;
  background: transparent;
}

.ll-autohide-handle span {
  display: block;
  width: 34px;
  height: 3px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.22);
}

.ll-overlay.ll-chrome-hidden .ll-autohide-handle {
  display: flex;
}

.ll-overlay.ll-chrome-hidden .ll-header,
.ll-overlay.ll-chrome-hidden .ll-toolbar,
.ll-overlay.ll-chrome-hidden .ll-footer-hint {
  max-height: 0 !important;
  opacity: 0 !important;
  padding-top: 0 !important;
  padding-bottom: 0 !important;
  border-width: 0 !important;
  overflow: hidden !important;
  pointer-events: none !important;
}

.ll-header,
.ll-toolbar,
.ll-footer-hint {
  max-height: 120px;
  opacity: 1;
  transition: opacity 160ms ease, max-height 180ms ease, padding 160ms ease;
}

/* Grouped More menu popover */
.ll-more-menu {
  position: absolute;
  top: 44px;
  right: 12px;
  z-index: 25;
  background: #141821;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 10px;
  padding: 5px;
  box-shadow: 0 14px 32px rgba(0, 0, 0, 0.72);
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 192px;
}

.ll-menu-section {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #64748B;
  padding: 6px 9px 3px;
}

.ll-menu-divider {
  height: 1px;
  background: rgba(255, 255, 255, 0.08);
  margin: 4px 4px;
}

.ll-menu-item {
  appearance: none;
  border: none;
  background: transparent;
  color: #E2E8F0;
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  text-align: left;
  padding: 7px 10px;
  border-radius: 6px;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.ll-menu-item:hover {
  background: rgba(245, 158, 11, 0.16);
  color: #FBBF24;
}

.ll-menu-item[data-active="true"] {
  color: #FBBF24;
  background: rgba(245, 158, 11, 0.12);
}

.ll-menu-badge {
  font-family: "JetBrains Mono", ui-monospace, monospace;
  font-size: 10px;
  color: #94A0B8;
}

.ll-menu-item[data-active="true"] .ll-menu-badge {
  color: #FBBF24;
}

.ll-more-btn-dot {
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: #F59E0B;
  display: none;
}

.ll-icon-btn[data-has-active="true"] .ll-more-btn-dot {
  display: inline-block;
}

/* Inline Line & Timing Editor */
.ll-edit-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 14px;
  border-bottom: 1px solid rgba(245, 158, 11, 0.3);
  background: rgba(245, 158, 11, 0.12);
  font-size: 11.5px;
  color: #FDE68A;
}

.ll-edit-banner-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.ll-line.ll-editing {
  opacity: 1 !important;
  transform: none !important;
  background: rgba(20, 24, 33, 0.96) !important;
  box-shadow: 0 0 0 1px rgba(245, 158, 11, 0.55) inset !important;
  cursor: default !important;
}

.ll-line-editor {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 2px 0;
}

.ll-ed-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.ll-ed-label {
  font-size: 10.5px;
  font-weight: 600;
  color: #94A0B8;
  width: 44px;
  flex-shrink: 0;
}

.ll-ed-input {
  flex: 1;
  min-width: 0;
  height: 28px;
  border-radius: 6px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(11, 13, 17, 0.85);
  color: #F8FAFC;
  font-family: inherit;
  font-size: 12px;
  padding: 0 8px;
  outline: none;
}

.ll-ed-input:focus {
  border-color: rgba(245, 158, 11, 0.72);
}

.ll-ed-input-time {
  width: 82px;
  flex: 0 0 82px;
  font-family: "JetBrains Mono", ui-monospace, monospace;
  font-variant-numeric: tabular-nums;
  text-align: center;
}

.ll-ed-mini-btn {
  appearance: none;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.05);
  color: #CBD5E1;
  font-family: inherit;
  font-size: 10.5px;
  font-weight: 600;
  height: 26px;
  padding: 0 7px;
  border-radius: 5px;
  cursor: pointer;
  white-space: nowrap;
}

.ll-ed-mini-btn:hover {
  background: rgba(245, 158, 11, 0.2);
  border-color: rgba(245, 158, 11, 0.5);
  color: #FBBF24;
}

.ll-ed-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  margin-top: 2px;
}

.ll-ed-actions-left,
.ll-ed-actions-right {
  display: flex;
  align-items: center;
  gap: 6px;
}

.ll-btn-danger-sm {
  appearance: none;
  border: 1px solid rgba(239, 68, 68, 0.4);
  background: rgba(239, 68, 68, 0.14);
  color: #FCA5A5;
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  height: 26px;
  padding: 0 9px;
  border-radius: 6px;
  cursor: pointer;
}

.ll-btn-danger-sm:hover {
  background: rgba(239, 68, 68, 0.25);
  color: #FEE2E2;
}

.ll-autohide-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  font-size: 11.5px;
  color: #CBD5E1;
  user-select: none;
}

.ll-autohide-check input {
  width: 14px;
  height: 14px;
  accent-color: #F59E0B;
  cursor: pointer;
}

.ll-shortcuts-panel {
  padding: 10px 14px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.09);
  background: rgba(15, 18, 25, 0.96);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ll-shortcuts-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11.5px;
  font-weight: 600;
  color: #F8FAFC;
}

.ll-shortcuts-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px 14px;
  font-size: 11px;
  color: #CBD5E1;
}

.ll-shortcut-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ll-kbd {
  font-family: "JetBrains Mono", ui-monospace, monospace;
  font-size: 10px;
  color: #FBBF24;
  background: rgba(245, 158, 11, 0.12);
  border: 1px solid rgba(245, 158, 11, 0.3);
  border-radius: 4px;
  padding: 1px 5px;
  white-space: nowrap;
}

.ll-practice-panel {
  padding: 10px 14px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.09);
  background: rgba(15, 18, 25, 0.96);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ll-practice-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  font-size: 11.5px;
  color: #CBD5E1;
}

.ll-practice-group {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.ll-practice-btn {
  appearance: none;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(255, 255, 255, 0.04);
  color: #CBD5E1;
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  height: 24px;
  padding: 0 8px;
  border-radius: 6px;
  cursor: pointer;
  white-space: nowrap;
  transition: background 140ms ease, color 140ms ease, border-color 140ms ease;
}

.ll-practice-btn:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.1);
  color: #F8FAFC;
}

.ll-practice-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.ll-practice-btn[data-active="true"] {
  background: rgba(245, 158, 11, 0.16);
  border-color: rgba(245, 158, 11, 0.48);
  color: #FBBF24;
}

.ll-overlay.ll-calm-highlight .ll-practice-btn[data-active="true"] {
  background: rgba(56, 189, 248, 0.15);
  border-color: rgba(56, 189, 248, 0.45);
  color: #7DD3FC;
}

.ll-practice-status {
  font-size: 11px;
  color: #94A0B8;
  line-height: 1.4;
}

.ll-practice-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 14px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.07);
  background: rgba(15, 18, 25, 0.78);
  font-size: 11px;
  color: #CBD5E1;
}

.ll-practice-strip-actions {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}

.ll-overlay.ll-resizing {
  transition: none !important;
  user-select: none !important;
}

.ll-resize-handle {
  position: absolute;
  z-index: 25;
  touch-action: none;
}

.ll-resize-e {
  top: 10px;
  bottom: 14px;
  right: 0;
  width: 7px;
  cursor: ew-resize;
}

.ll-resize-w {
  top: 10px;
  bottom: 14px;
  left: 0;
  width: 7px;
  cursor: ew-resize;
}

.ll-resize-s {
  left: 14px;
  right: 14px;
  bottom: 0;
  height: 7px;
  cursor: ns-resize;
}

.ll-resize-sw {
  left: 0;
  bottom: 0;
  width: 14px;
  height: 14px;
  cursor: nesw-resize;
}

.ll-resize-se {
  right: 0;
  bottom: 0;
  width: 18px;
  height: 18px;
  cursor: nwse-resize;
  display: flex;
  align-items: flex-end;
  justify-content: flex-end;
  padding: 4px;
  opacity: 0.45;
  transition: opacity 160ms ease;
}

.ll-overlay:hover .ll-resize-se,
.ll-resize-se:hover,
.ll-overlay.ll-resizing .ll-resize-se {
  opacity: 0.92;
}

.ll-overlay.ll-chrome-hidden .ll-resize-se {
  opacity: 0;
}

.ll-resize-se::before {
  content: "";
  width: 9px;
  height: 9px;
  background: linear-gradient(
    135deg,
    transparent 0%,
    transparent 42%,
    rgba(226, 232, 240, 0.55) 42%,
    rgba(226, 232, 240, 0.55) 52%,
    transparent 52%,
    transparent 74%,
    rgba(251, 191, 36, 0.78) 74%,
    rgba(251, 191, 36, 0.78) 84%,
    transparent 84%
  );
  border-radius: 1px;
}

.ll-overlay.ll-subtitle-mode .ll-resize-s,
.ll-overlay.ll-subtitle-mode .ll-resize-se,
.ll-overlay.ll-subtitle-mode .ll-resize-sw,
.ll-overlay.ll-collapsed .ll-resize-s,
.ll-overlay.ll-collapsed .ll-resize-se,
.ll-overlay.ll-collapsed .ll-resize-sw {
  display: none;
}

.ll-hidden {
  display: none !important;
}
`;

/**
 * Self-contained Shadow DOM Floating Synced Lyrics Overlay.
 * Shared identically between the Web Studio stage and the Chrome MV3 content script.
 */
export class ShadowLyricsOverlay {
  private hostEl: HTMLElement;
  private shadowRoot: ShadowRoot;
  private containerEl: HTMLDivElement;
  private autoHideHandleEl: HTMLDivElement;
  private headerEl: HTMLDivElement;
  private metaEl: HTMLSpanElement;
  private toolbarEl: HTMLDivElement;
  private drawerEl: HTMLDivElement;
  private drawerInputEl: HTMLInputElement;
  private drawerListEl: HTMLDivElement;
  private displayPanelEl: HTMLDivElement;
  private displayHintEl: HTMLDivElement;
  private syncPanelEl: HTMLDivElement;
  private fontScaleInputEl: HTMLInputElement;
  private fontScaleValEl: HTMLSpanElement;
  private opacityInputEl: HTMLInputElement;
  private opacityValEl: HTMLSpanElement;
  private motionGlideBtn: HTMLButtonElement;
  private motionFocusBtn: HTMLButtonElement;
  private motionClassicBtn: HTMLButtonElement;
  private toneCalmBtn: HTMLButtonElement;
  private toneAmberBtn: HTMLButtonElement;
  private autoHideCheckboxEl: HTMLInputElement;
  private tapBannerEl: HTMLDivElement;
  private tapBannerTextEl: HTMLSpanElement;
  private editBannerEl: HTMLDivElement;
  private shortcutsPanelEl: HTMLDivElement;
  private practicePanelEl: HTMLDivElement;
  private practiceSpeedRowEl: HTMLDivElement;
  private practiceSpeedButtons: Array<{ rate: number; btn: HTMLButtonElement }> = [];
  private practiceLoopLineBtn: HTMLButtonElement;
  private practiceSetABtn: HTMLButtonElement;
  private practiceSetBBtn: HTMLButtonElement;
  private practiceClearLoopBtn: HTMLButtonElement;
  private practiceStatusEl: HTMLDivElement;
  private practiceStripEl: HTMLDivElement;
  private practiceStripTextEl: HTMLSpanElement;
  private practiceStripClearBtn: HTMLButtonElement;
  private wordPopoverEl: HTMLDivElement;
  private logsDrawerEl: HTMLDivElement;
  private logsListEl: HTMLDivElement;
  private bodyEl: HTMLDivElement;
  private collapsedEl: HTMLDivElement;
  private footerEl: HTMLDivElement;
  private moreMenuEl: HTMLDivElement;

  private barModeBtn: HTMLButtonElement;
  private displayBtn: HTMLButtonElement;
  private editBtn: HTMLButtonElement;
  private moreBtn: HTMLButtonElement;
  private practiceBtn: HTMLButtonElement;
  private tapSyncBtn: HTMLButtonElement;
  private syncTapBtn: HTMLButtonElement;
  private logsBtn: HTMLButtonElement;
  private matchesBtn: HTMLButtonElement;
  private refreshBtn: HTMLButtonElement;
  private shortcutsBtn: HTMLButtonElement;
  private origBtn: HTMLButtonElement;
  private pronBtn: HTMLButtonElement;
  private transBtn: HTMLButtonElement;
  private karaokeBtn: HTMLButtonElement;
  private syncToggleBtn: HTMLButtonElement;
  private langSelect: HTMLSelectElement;
  private offsetGroupEl: HTMLDivElement;
  private offsetValBtn: HTMLButtonElement;
  private syncHintEl: HTMLSpanElement;
  private syncUndoBtn: HTMLButtonElement;
  private collapseBtn: HTMLButtonElement;

  private state: OverlayState;
  private callbacks: OverlayCallbacks;
  private lastActiveIndex = -2;
  private lastLinesSignature = '';
  private lastCollapsedSignature = '';
  private lastDrawerSignature = '';
  private lastLogsSignature = '';
  private lastRenderedTrackKey = '';
  private linesTrackEl: HTMLDivElement | null = null;
  private interimEl: HTMLDivElement | null = null;
  private scrollRafId: number | null = null;
  private scrollCurrentTop = 0;
  private scrollTargetTop = 0;
  private scrollVelocity = 0;
  private scrollLastFrameTs = 0;
  private scrollOmega = 7.4;
  private userManualScrollUntil = 0;
  private moreMenuOpen = false;
  private matchDrawerOpen = false;
  private displayPanelOpen = false;
  private syncPanelOpen = false;
  private shortcutsPanelOpen = false;
  private practicePanelOpen = false;
  private practiceLoop: PracticeLoopRange | null = null;
  private practicePendingStartIndex: number | null = null;
  private loopRepeatCount = 0;
  private lastLoopSeekAtMs = 0;
  private syncAnchorA: { trackKey: string; point: SyncAnchorPoint } | null = null;
  private driftUndoSnapshot: {
    trackKey: string;
    lines: AnnotatedLine[];
    prevOffsetMs: number;
  } | null = null;
  private dismissedMismatchTrackKey = '';
  private isSearchingManual = false;
  private manualCandidates: LrclibTrack[] | null = null;
  private tapSyncActive = false;
  private tapSyncCursor = 0;
  private tapDraftTimestamps: number[] = [];
  private editModeActive = false;
  private editingLineId: string | null = null;
  private editUndoStack: AnnotatedLine[][] = [];
  private editUndoBtn!: HTMLButtonElement;
  private lastUndoTrackKey = '';
  private isPointerInside = false;
  private wordLookupCache = new Map<string, WordBreakdown>();
  private wordSegmenter: {
    segment: (input: string) => Iterable<{ segment: string; isWordLike?: boolean }>;
  } | null = null;
  private wordPopoverOpen = false;
  private wordPopoverSeq = 0;
  private syncFeedbackText = '';
  private hoverHintText = '';
  private syncFeedbackTimer: number | null = null;
  private isDragging = false;
  private dragOffset = { x: 0, y: 0 };
  private isResizing = false;
  private resizeState: {
    dir: 'e' | 'w' | 's' | 'se' | 'sw';
    startClientX: number;
    startClientY: number;
    startWidth: number;
    startBodyHeight: number;
    startPosX: number;
    isSubtitleBar: boolean;
    movedLeftEdge: boolean;
  } | null = null;
  private boundsContainer: HTMLElement | null;
  private boundTapKeyHandler: (e: KeyboardEvent) => void;
  private boundShortcutKeyHandler: (e: KeyboardEvent) => void;

  constructor(
    mountTarget: HTMLElement,
    callbacks: OverlayCallbacks,
    options?: { positionMode?: 'fixed' | 'absolute'; boundsContainer?: HTMLElement | null }
  ) {
    this.callbacks = callbacks;
    this.boundsContainer = options?.boundsContainer ?? null;
    this.state = {
      mode: 'lrc',
      track: null,
      lines: [],
      currentTimeMs: 0,
      interimText: '',
      liveStatus: 'idle',
      isLoading: false,
      prefs: { ...DEFAULT_OVERLAY_PREFS },
    };

    this.hostEl = document.createElement('div');
    this.hostEl.id = 'lyriclens-shadow-host';
    this.hostEl.style.setProperty('--ll-position', options?.positionMode ?? 'fixed');
    mountTarget.appendChild(this.hostEl);

    this.shadowRoot = this.hostEl.attachShadow({ mode: 'open' });

    const styleEl = document.createElement('style');
    styleEl.textContent = SHADOW_STYLES;
    this.shadowRoot.appendChild(styleEl);

    // Main floating card
    this.containerEl = document.createElement('div');
    this.containerEl.className = 'll-overlay';
    this.shadowRoot.appendChild(this.containerEl);

    // Subtle top handle shown when controls are auto-hidden
    this.autoHideHandleEl = document.createElement('div');
    this.autoHideHandleEl.className = 'll-autohide-handle';
    this.autoHideHandleEl.title = 'Hover to reveal LyricLens controls';
    this.autoHideHandleEl.appendChild(document.createElement('span'));

    // Header (drag handle + decluttered primary controls)
    this.headerEl = document.createElement('div');
    this.headerEl.className = 'll-header';

    const brandGroup = document.createElement('div');
    brandGroup.className = 'll-brand-group';

    const grip = document.createElement('div');
    grip.className = 'll-grip';
    grip.setAttribute('aria-hidden', 'true');
    grip.append(
      document.createElement('span'),
      document.createElement('span'),
      document.createElement('span')
    );

    const titleWrap = document.createElement('div');
    titleWrap.className = 'll-title-wrap';
    const wordmark = document.createElement('span');
    wordmark.className = 'll-wordmark';
    wordmark.textContent = 'LyricLens';
    this.metaEl = document.createElement('span');
    this.metaEl.className = 'll-meta-inline';
    titleWrap.append(wordmark, this.metaEl);
    brandGroup.append(grip, titleWrap);

    const headerActions = document.createElement('div');
    headerActions.className = 'll-header-actions';

    this.barModeBtn = document.createElement('button');
    this.barModeBtn.className = 'll-icon-btn';
    this.barModeBtn.type = 'button';
    this.barModeBtn.textContent = 'Subtitle';
    this.barModeBtn.title = 'Switch to a compact bottom subtitle bar (Alt+B)';
    this.barModeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const nextMode = this.state.prefs.viewMode === 'subtitle' ? 'card' : 'subtitle';
      this.callbacks.onUpdatePrefs({ viewMode: nextMode });
    });

    this.displayBtn = document.createElement('button');
    this.displayBtn.className = 'll-icon-btn';
    this.displayBtn.type = 'button';
    this.displayBtn.textContent = 'Display';
    this.displayBtn.title = 'Adjust text size, background opacity, scrolling motion, and highlight tone';
    this.displayBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.displayPanelOpen = !this.displayPanelOpen;
      this.displayBtn.dataset.active = String(this.displayPanelOpen);
      this.displayPanelEl.classList.toggle('ll-hidden', !this.displayPanelOpen);
      this.updateChromeAutoHide();
    });

    this.moreBtn = document.createElement('button');
    this.moreBtn.className = 'll-icon-btn';
    this.moreBtn.type = 'button';
    this.moreBtn.title = 'More tools: Practice loop & speed, switch wrong lyrics, edit lyrics, and export';
    const moreLabel = document.createElement('span');
    moreLabel.textContent = '⋯';
    moreLabel.style.fontSize = '14px';
    moreLabel.style.lineHeight = '1';
    const moreDot = document.createElement('span');
    moreDot.className = 'll-more-btn-dot';
    this.moreBtn.append(moreLabel, moreDot);
    this.moreBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.moreMenuOpen = !this.moreMenuOpen;
      this.moreBtn.dataset.active = String(this.moreMenuOpen);
      this.moreMenuEl.classList.toggle('ll-hidden', !this.moreMenuOpen);
      this.updateChromeAutoHide();
    });

    headerActions.append(this.barModeBtn, this.displayBtn, this.moreBtn);

    if (callbacks.onClose) {
      const closeBtn = document.createElement('button');
      closeBtn.className = 'll-icon-btn';
      closeBtn.type = 'button';
      closeBtn.textContent = 'Hide';
      closeBtn.title = 'Hide lyrics overlay (press Alt+L anytime to show it again)';
      closeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        callbacks.onClose?.();
      });
      headerActions.append(closeBtn);
    }

    this.headerEl.append(brandGroup, headerActions);

    // Grouped More Tools + Export popover menu
    this.moreMenuEl = document.createElement('div');
    this.moreMenuEl.className = 'll-more-menu ll-hidden';
    this.moreMenuEl.addEventListener('click', (e) => e.stopPropagation());

    const toolsHeader = document.createElement('div');
    toolsHeader.className = 'll-menu-section';
    toolsHeader.textContent = 'Song Tools';
    this.moreMenuEl.appendChild(toolsHeader);

    this.matchesBtn = document.createElement('button');
    this.matchesBtn.className = 'll-menu-item';
    this.matchesBtn.type = 'button';
    this.matchesBtn.textContent = 'Wrong lyrics? (Switch)';
    this.matchesBtn.title = 'Pick a different lyrics match or search manually for this song';
    this.matchesBtn.addEventListener('click', () => {
      this.closeMoreMenu();
      this.toggleMatchDrawer(!this.matchDrawerOpen);
    });

    this.editBtn = document.createElement('button');
    this.editBtn.className = 'll-menu-item';
    this.editBtn.type = 'button';
    this.editBtn.textContent = 'Edit lyrics';
    this.editBtn.title = 'Fix lyric typos, pronunciation, translation, or timestamps (Alt+E)';
    this.editBtn.addEventListener('click', () => {
      this.closeMoreMenu();
      this.toggleEditMode(!this.editModeActive);
    });

    this.tapSyncBtn = document.createElement('button');
    this.tapSyncBtn.className = 'll-menu-item';
    this.tapSyncBtn.type = 'button';
    this.tapSyncBtn.textContent = 'Tap along (Space)';
    this.tapSyncBtn.title = 'Press Spacebar as each line starts to re-time the whole song';
    this.tapSyncBtn.addEventListener('click', () => {
      this.closeMoreMenu();
      if (this.tapSyncActive) {
        this.cancelTapSync();
      } else {
        this.syncPanelOpen = false;
        this.startTapSync();
      }
    });

    this.refreshBtn = document.createElement('button');
    this.refreshBtn.className = 'll-menu-item';
    this.refreshBtn.type = 'button';
    this.refreshBtn.textContent = 'Refresh Lyrics';
    this.refreshBtn.title = 'Re-fetch and re-translate lyrics for this song';
    this.refreshBtn.addEventListener('click', () => {
      this.closeMoreMenu();
      this.manualCandidates = null;
      this.callbacks.onRefreshSong?.();
    });

    this.collapseBtn = document.createElement('button');
    this.collapseBtn.className = 'll-menu-item';
    this.collapseBtn.type = 'button';
    this.collapseBtn.textContent = 'Collapse overlay';
    this.collapseBtn.title = 'Shrink the overlay down to a single-line preview';
    this.collapseBtn.addEventListener('click', () => {
      this.closeMoreMenu();
      this.callbacks.onUpdatePrefs({ collapsed: !this.state.prefs.collapsed });
    });

    this.logsBtn = document.createElement('button');
    this.logsBtn.className = 'll-menu-item';
    this.logsBtn.type = 'button';
    this.logsBtn.textContent = 'Diagnostic Logs';
    this.logsBtn.title = 'Show technical lookup and timing events for troubleshooting';
    this.logsBtn.addEventListener('click', () => {
      this.closeMoreMenu();
      this.callbacks.onUpdatePrefs({ showLogs: !this.state.prefs.showLogs });
    });

    this.practiceBtn = document.createElement('button');
    this.practiceBtn.className = 'll-menu-item';
    this.practiceBtn.type = 'button';
    this.practiceBtn.textContent = 'Practice (Loop & Speed)';
    this.practiceBtn.title = 'Loop a tricky line or chorus and slow down playback speed';
    this.practiceBtn.addEventListener('click', () => {
      this.closeMoreMenu();
      this.togglePracticePanel(!this.practicePanelOpen);
    });

    this.shortcutsBtn = document.createElement('button');
    this.shortcutsBtn.className = 'll-menu-item';
    this.shortcutsBtn.type = 'button';
    this.shortcutsBtn.textContent = 'Keyboard Shortcuts (Alt)';
    this.shortcutsBtn.title = 'View all keyboard shortcuts (safe to use on YouTube)';
    this.shortcutsBtn.addEventListener('click', () => {
      this.closeMoreMenu();
      this.shortcutsPanelOpen = !this.shortcutsPanelOpen;
      this.shortcutsBtn.dataset.active = String(this.shortcutsPanelOpen);
      this.shortcutsPanelEl.classList.toggle('ll-hidden', !this.shortcutsPanelOpen);
      this.updateChromeAutoHide();
    });

    this.moreMenuEl.append(
      this.practiceBtn,
      this.matchesBtn,
      this.editBtn,
      this.tapSyncBtn,
      this.refreshBtn,
      this.collapseBtn,
      this.logsBtn,
      this.shortcutsBtn
    );

    const divider = document.createElement('div');
    divider.className = 'll-menu-divider';
    this.moreMenuEl.appendChild(divider);

    const exportHeader = document.createElement('div');
    exportHeader.className = 'll-menu-section';
    exportHeader.textContent = 'Export Lyrics';
    this.moreMenuEl.appendChild(exportHeader);

    const exportOptions: Array<{ label: string; action: () => void }> = [
      { label: 'Copy transcript', action: () => this.handleCopy('txt') },
      { label: 'Download Text (.txt)', action: () => this.handleDownload('txt') },
      { label: 'Download Markdown (.md)', action: () => this.handleDownload('md') },
      { label: 'Download Synced (.lrc)', action: () => this.handleDownload('lrc') },
    ];
    for (const opt of exportOptions) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'll-menu-item';
      item.textContent = opt.label;
      item.addEventListener('click', () => {
        this.closeMoreMenu();
        opt.action();
      });
      this.moreMenuEl.appendChild(item);
    }

    // Toolbar (independent toggles + target language + sync offset)
    this.toolbarEl = document.createElement('div');
    this.toolbarEl.className = 'll-toolbar';

    const toggleGroup = document.createElement('div');
    toggleGroup.className = 'll-toggle-group';

    this.origBtn = this.makeToggleBtn('Original', () => {
      this.callbacks.onUpdatePrefs({ showOriginal: !this.state.prefs.showOriginal });
    });
    this.origBtn.title = 'Show or hide the original song lyrics';
    this.pronBtn = this.makeToggleBtn('Pronunciation', () => {
      this.callbacks.onUpdatePrefs({ showPronunciation: !this.state.prefs.showPronunciation });
    });
    this.pronBtn.title = 'Show or hide pronunciation guide (Pinyin, Romaji, Romanization)';
    this.transBtn = this.makeToggleBtn('Translation', () => {
      this.callbacks.onUpdatePrefs({ showTranslation: !this.state.prefs.showTranslation });
    });
    this.transBtn.title = 'Show or hide translated meaning under each lyric line';
    this.karaokeBtn = this.makeToggleBtn('Karaoke', () => {
      const nextIsKaraoke = (this.state.prefs.pronunciationStyle ?? 'standard') !== 'karaoke';
      this.callbacks.onUpdatePrefs({
        pronunciationStyle: nextIsKaraoke ? 'karaoke' : 'standard',
      });
      this.showSyncFeedback(
        nextIsKaraoke ? 'Karaoke sing-along mode on' : 'Standard display mode'
      );
    });
    this.karaokeBtn.title =
      'Sweep-highlight each line in real time as it sings (Alt+K)';
    toggleGroup.append(this.origBtn, this.pronBtn, this.transBtn, this.karaokeBtn);

    const rightControls = document.createElement('div');
    rightControls.className = 'll-right-controls';

    this.langSelect = document.createElement('select');
    this.langSelect.className = 'll-select';
    this.langSelect.setAttribute('aria-label', 'Target translation language');
    this.langSelect.title = 'Choose the language to translate lyrics into';
    for (const lang of TARGET_LANGUAGES) {
      const opt = document.createElement('option');
      opt.value = lang;
      opt.textContent = lang;
      this.langSelect.appendChild(opt);
    }
    this.langSelect.addEventListener('change', () => {
      this.callbacks.onTargetLanguageChange(this.langSelect.value);
    });

    this.syncToggleBtn = this.makeToggleBtn('Sync', () => {
      this.syncPanelOpen = !this.syncPanelOpen;
      this.lastLinesSignature = '';
      this.update(this.state);
    });
    this.syncToggleBtn.title = 'Fix early/late lyrics or gradual speed drift (Alt+[ / Alt+])';

    rightControls.append(this.langSelect, this.syncToggleBtn);
    this.toolbarEl.append(toggleGroup, rightControls);

    // Tucked Timing Sync Panel (opens from compact Sync button on toolbar)
    this.syncPanelEl = document.createElement('div');
    this.syncPanelEl.className = 'll-sync-panel ll-hidden';

    const syncLeft = document.createElement('div');
    syncLeft.className = 'll-sync-panel-left';

    const syncLbl = document.createElement('span');
    syncLbl.textContent = 'Timing';

    this.offsetGroupEl = document.createElement('div');
    this.offsetGroupEl.className = 'll-offset-group';

    const minusBtn = document.createElement('button');
    minusBtn.type = 'button';
    minusBtn.className = 'll-offset-btn';
    minusBtn.textContent = '-0.5s';
    minusBtn.title = 'Make lyrics appear 0.5 seconds earlier (Alt+[)';
    minusBtn.addEventListener('click', () => {
      this.callbacks.onUpdatePrefs({ offsetMs: this.state.prefs.offsetMs - 500 });
    });

    this.offsetValBtn = document.createElement('button');
    this.offsetValBtn.type = 'button';
    this.offsetValBtn.className = 'll-offset-val';
    this.offsetValBtn.title = 'Reset timing offset back to 0.0s (Alt+0)';
    this.offsetValBtn.addEventListener('click', () => {
      this.callbacks.onUpdatePrefs({ offsetMs: 0 });
      this.showSyncFeedback('Timing offset reset to 0.0s');
    });

    const plusBtn = document.createElement('button');
    plusBtn.type = 'button';
    plusBtn.className = 'll-offset-btn';
    plusBtn.textContent = '+0.5s';
    plusBtn.title = 'Make lyrics appear 0.5 seconds later (Alt+])';
    plusBtn.addEventListener('click', () => {
      this.callbacks.onUpdatePrefs({ offsetMs: this.state.prefs.offsetMs + 500 });
    });

    this.offsetGroupEl.append(minusBtn, this.offsetValBtn, plusBtn);

    this.syncTapBtn = document.createElement('button');
    this.syncTapBtn.type = 'button';
    this.syncTapBtn.className = 'll-practice-btn';
    this.syncTapBtn.textContent = 'Tap along';
    this.syncTapBtn.title = 'Press Spacebar as each line begins to re-time the whole song';
    this.syncTapBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.syncPanelOpen = false;
      this.startTapSync();
    });

    this.syncUndoBtn = document.createElement('button');
    this.syncUndoBtn.type = 'button';
    this.syncUndoBtn.className = 'll-practice-btn ll-hidden';
    this.syncUndoBtn.textContent = 'Undo drift';
    this.syncUndoBtn.title = 'Revert the last 2-point drift speed calibration';
    this.syncUndoBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.undoDriftCalibration();
    });

    this.syncHintEl = document.createElement('span');
    this.syncHintEl.className = 'll-sync-panel-hint';
    this.syncHintEl.textContent =
      'Click "Match now" on the singing line — click a later line too if it drifts';

    syncLeft.append(syncLbl, this.offsetGroupEl, this.syncTapBtn, this.syncUndoBtn, this.syncHintEl);

    const syncDoneBtn = document.createElement('button');
    syncDoneBtn.type = 'button';
    syncDoneBtn.className = 'll-icon-btn';
    syncDoneBtn.style.height = '22px';
    syncDoneBtn.style.fontSize = '10.5px';
    syncDoneBtn.textContent = 'Done';
    syncDoneBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.syncPanelOpen = false;
      this.lastLinesSignature = '';
      this.update(this.state);
    });

    this.syncPanelEl.append(syncLeft, syncDoneBtn);

    // Inline Match Switcher Drawer
    this.drawerEl = document.createElement('div');
    this.drawerEl.className = 'll-drawer ll-hidden';

    const searchRow = document.createElement('form');
    searchRow.className = 'll-drawer-search';
    searchRow.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.runManualDrawerSearch();
    });

    this.drawerInputEl = document.createElement('input');
    this.drawerInputEl.type = 'text';
    this.drawerInputEl.className = 'll-drawer-input';
    this.drawerInputEl.placeholder = 'Search original song title or artist on LRCLIB...';
    this.drawerInputEl.addEventListener('keydown', (e) => {
      // Prevent YouTube keyboard shortcuts (Space, K, J, L, F) while typing inside Shadow DOM
      e.stopPropagation();
    });

    const searchBtn = document.createElement('button');
    searchBtn.type = 'submit';
    searchBtn.className = 'll-btn-primary';
    searchBtn.textContent = 'Search';

    const closeDrawerBtn = document.createElement('button');
    closeDrawerBtn.type = 'button';
    closeDrawerBtn.className = 'll-btn-secondary';
    closeDrawerBtn.textContent = 'Close';
    closeDrawerBtn.addEventListener('click', () => {
      this.toggleMatchDrawer(false);
    });

    searchRow.append(this.drawerInputEl, searchBtn, closeDrawerBtn);

    this.drawerListEl = document.createElement('div');
    this.drawerListEl.className = 'll-match-list';

    this.drawerEl.append(searchRow, this.drawerListEl);

    // Display Settings Panel (Aa: font size + opacity)
    this.displayPanelEl = document.createElement('div');
    this.displayPanelEl.className = 'll-display-panel ll-hidden';

    const fontGroup = document.createElement('label');
    fontGroup.className = 'll-slider-group';
    const fontLbl = document.createElement('span');
    fontLbl.textContent = 'Size';
    this.fontScaleInputEl = document.createElement('input');
    this.fontScaleInputEl.type = 'range';
    this.fontScaleInputEl.min = '0.85';
    this.fontScaleInputEl.max = '1.4';
    this.fontScaleInputEl.step = '0.05';
    this.fontScaleInputEl.value = '1';
    this.fontScaleValEl = document.createElement('span');
    this.fontScaleValEl.className = 'll-slider-val';
    this.fontScaleValEl.textContent = '1.0x';
    this.fontScaleInputEl.addEventListener('input', () => {
      const v = Number(this.fontScaleInputEl.value) || 1;
      this.callbacks.onUpdatePrefs({ fontScale: v });
    });
    fontGroup.append(fontLbl, this.fontScaleInputEl, this.fontScaleValEl);

    const opGroup = document.createElement('label');
    opGroup.className = 'll-slider-group';
    const opLbl = document.createElement('span');
    opLbl.textContent = 'Opacity';
    this.opacityInputEl = document.createElement('input');
    this.opacityInputEl.type = 'range';
    this.opacityInputEl.min = '0.25';
    this.opacityInputEl.max = '0.96';
    this.opacityInputEl.step = '0.05';
    this.opacityInputEl.value = '0.92';
    this.opacityValEl = document.createElement('span');
    this.opacityValEl.className = 'll-slider-val';
    this.opacityValEl.textContent = '92%';
    this.opacityInputEl.addEventListener('input', () => {
      const v = Number(this.opacityInputEl.value) || 0.92;
      this.callbacks.onUpdatePrefs({ opacity: v });
    });
    opGroup.append(opLbl, this.opacityInputEl, this.opacityValEl);

    const motionGroup = document.createElement('div');
    motionGroup.className = 'll-style-group';
    const motionLbl = document.createElement('span');
    motionLbl.textContent = 'Motion';
    const motionSeg = document.createElement('div');
    motionSeg.className = 'll-seg-group';
    motionSeg.setAttribute('role', 'group');
    motionSeg.setAttribute('aria-label', 'Line transition style');

    this.motionGlideBtn = document.createElement('button');
    this.motionGlideBtn.type = 'button';
    this.motionGlideBtn.className = 'll-seg-btn';
    this.motionGlideBtn.textContent = 'Glide';
    this.motionGlideBtn.title =
      'Smooth Glide: fixed line heights with gentle eased scroll (no text jumping)';
    this.motionGlideBtn.dataset.active = 'true';
    this.motionGlideBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.callbacks.onUpdatePrefs({ transitionStyle: 'glide' });
    });

    this.motionFocusBtn = document.createElement('button');
    this.motionFocusBtn.type = 'button';
    this.motionFocusBtn.className = 'll-seg-btn';
    this.motionFocusBtn.textContent = 'Focus';
    this.motionFocusBtn.title =
      'Focus Stage: 2-line fixed anchor (Current + Up Next, zero scrolling)';
    this.motionFocusBtn.dataset.active = 'false';
    this.motionFocusBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.callbacks.onUpdatePrefs({ transitionStyle: 'focus' });
    });

    this.motionClassicBtn = document.createElement('button');
    this.motionClassicBtn.type = 'button';
    this.motionClassicBtn.className = 'll-seg-btn';
    this.motionClassicBtn.textContent = 'Classic';
    this.motionClassicBtn.title = 'Classic list view with larger active font';
    this.motionClassicBtn.dataset.active = 'false';
    this.motionClassicBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.callbacks.onUpdatePrefs({ transitionStyle: 'classic' });
    });

    motionSeg.append(this.motionGlideBtn, this.motionFocusBtn, this.motionClassicBtn);
    motionGroup.append(motionLbl, motionSeg);

    const toneGroup = document.createElement('div');
    toneGroup.className = 'll-style-group';
    const toneLbl = document.createElement('span');
    toneLbl.textContent = 'Tone';
    const toneSeg = document.createElement('div');
    toneSeg.className = 'll-seg-group';
    toneSeg.setAttribute('role', 'group');
    toneSeg.setAttribute('aria-label', 'Active line highlight tone');

    this.toneCalmBtn = document.createElement('button');
    this.toneCalmBtn.type = 'button';
    this.toneCalmBtn.className = 'll-seg-btn';
    this.toneCalmBtn.textContent = 'Calm';
    this.toneCalmBtn.title =
      'Low-glare warm-white active line with subtle accent bar (easier on the eyes)';
    this.toneCalmBtn.dataset.active = 'true';
    this.toneCalmBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.callbacks.onUpdatePrefs({ calmHighlight: true });
    });

    this.toneAmberBtn = document.createElement('button');
    this.toneAmberBtn.type = 'button';
    this.toneAmberBtn.className = 'll-seg-btn';
    this.toneAmberBtn.textContent = 'Amber';
    this.toneAmberBtn.title = 'Classic bright amber highlight box';
    this.toneAmberBtn.dataset.active = 'false';
    this.toneAmberBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.callbacks.onUpdatePrefs({ calmHighlight: false });
    });

    toneSeg.append(this.toneCalmBtn, this.toneAmberBtn);
    toneGroup.append(toneLbl, toneSeg);

    const autoHideLabel = document.createElement('label');
    autoHideLabel.className = 'll-autohide-check';
    autoHideLabel.title = 'Fade controls out when not hovering so lyrics float cleanly over video';
    this.autoHideCheckboxEl = document.createElement('input');
    this.autoHideCheckboxEl.type = 'checkbox';
    this.autoHideCheckboxEl.checked = true;
    this.autoHideCheckboxEl.addEventListener('change', () => {
      this.callbacks.onUpdatePrefs({ autoHideControls: this.autoHideCheckboxEl.checked });
    });
    const autoHideText = document.createElement('span');
    autoHideText.textContent = 'Auto-hide controls';
    autoHideLabel.append(this.autoHideCheckboxEl, autoHideText);

    this.displayHintEl = document.createElement('div');
    this.displayHintEl.className = 'll-display-hint';
    this.displayHintEl.textContent =
      'Glide: smooth scrolling without text jumping · Calm: low-glare warm highlight';

    this.displayPanelEl.append(
      fontGroup,
      opGroup,
      motionGroup,
      toneGroup,
      autoHideLabel,
      this.displayHintEl
    );

    // Inline Edit Lyrics Banner
    this.editBannerEl = document.createElement('div');
    this.editBannerEl.className = 'll-edit-banner ll-hidden';
    const editBannerTxt = document.createElement('span');
    editBannerTxt.textContent = 'Edit Mode · Click any lyric row to fix text, pronunciation, translation, or timing';
    const editBannerActions = document.createElement('div');
    editBannerActions.className = 'll-edit-banner-actions';

    this.editUndoBtn = document.createElement('button');
    this.editUndoBtn.type = 'button';
    this.editUndoBtn.className = 'll-btn-secondary';
    this.editUndoBtn.style.height = '24px';
    this.editUndoBtn.style.padding = '0 8px';
    this.editUndoBtn.style.fontSize = '11px';
    this.editUndoBtn.textContent = 'Undo';
    this.editUndoBtn.disabled = true;
    this.editUndoBtn.title = 'Undo last lyric or timing edit';
    this.editUndoBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.undoLastEdit();
    });

    const addLineNowBtn = document.createElement('button');
    addLineNowBtn.type = 'button';
    addLineNowBtn.className = 'll-btn-secondary';
    addLineNowBtn.style.height = '24px';
    addLineNowBtn.style.padding = '0 8px';
    addLineNowBtn.style.fontSize = '11px';
    addLineNowBtn.textContent = '+ Add Line';
    addLineNowBtn.title = 'Insert a new lyric line at the current playback time';
    addLineNowBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.addNewLineAtCurrentTime();
    });

    const doneEditBtn = document.createElement('button');
    doneEditBtn.type = 'button';
    doneEditBtn.className = 'll-btn-primary';
    doneEditBtn.style.height = '24px';
    doneEditBtn.style.padding = '0 9px';
    doneEditBtn.style.fontSize = '11px';
    doneEditBtn.textContent = 'Done';
    doneEditBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleEditMode(false);
    });

    editBannerActions.append(this.editUndoBtn, addLineNowBtn, doneEditBtn);
    this.editBannerEl.append(editBannerTxt, editBannerActions);

    // Spacebar Tap-to-Sync Recorder Banner
    this.tapBannerEl = document.createElement('div');
    this.tapBannerEl.className = 'll-tap-banner ll-hidden';
    this.tapBannerTextEl = document.createElement('span');
    this.tapBannerTextEl.textContent = 'Tap Sync: Press SPACE as each line begins · Backspace undo';
    const tapActions = document.createElement('div');
    tapActions.className = 'll-tap-actions';

    const tapUndoBtn = document.createElement('button');
    tapUndoBtn.type = 'button';
    tapUndoBtn.className = 'll-btn-secondary';
    tapUndoBtn.style.height = '24px';
    tapUndoBtn.style.padding = '0 8px';
    tapUndoBtn.style.fontSize = '11px';
    tapUndoBtn.textContent = 'Undo';
    tapUndoBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.undoTapSync();
    });

    const tapSaveBtn = document.createElement('button');
    tapSaveBtn.type = 'button';
    tapSaveBtn.className = 'll-btn-primary';
    tapSaveBtn.style.height = '24px';
    tapSaveBtn.style.padding = '0 9px';
    tapSaveBtn.style.fontSize = '11px';
    tapSaveBtn.textContent = 'Save';
    tapSaveBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.saveTapSync();
    });

    const tapCancelBtn = document.createElement('button');
    tapCancelBtn.type = 'button';
    tapCancelBtn.className = 'll-btn-secondary';
    tapCancelBtn.style.height = '24px';
    tapCancelBtn.style.padding = '0 8px';
    tapCancelBtn.style.fontSize = '11px';
    tapCancelBtn.textContent = 'Cancel';
    tapCancelBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.cancelTapSync();
    });

    tapActions.append(tapUndoBtn, tapSaveBtn, tapCancelBtn);
    this.tapBannerEl.append(this.tapBannerTextEl, tapActions);

    // Click-any-word Breakdown Popover
    this.wordPopoverEl = document.createElement('div');
    this.wordPopoverEl.className = 'll-word-popover ll-hidden';

    // Body (scrollable karaoke list)
    this.bodyEl = document.createElement('div');
    this.bodyEl.className = 'll-body';

    // Collapsed / Subtitle Bar active-line preview
    this.collapsedEl = document.createElement('div');
    this.collapsedEl.className = 'll-collapsed-preview ll-hidden';

    // Live Under-the-Hood Debug Logs Drawer (opt-in via Logs toggle)
    this.logsDrawerEl = document.createElement('div');
    this.logsDrawerEl.className = 'll-logs-drawer ll-hidden';
    const logsHead = document.createElement('div');
    logsHead.className = 'll-logs-head';
    const logsTitle = document.createElement('span');
    logsTitle.className = 'll-logs-title';
    logsTitle.textContent = 'LyricLens · Diagnostic Logs';
    const logsActions = document.createElement('div');
    logsActions.className = 'll-logs-actions';

    const copyLogsBtn = document.createElement('button');
    copyLogsBtn.type = 'button';
    copyLogsBtn.className = 'll-icon-btn';
    copyLogsBtn.textContent = 'Copy';
    copyLogsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const lines = (this.state.debugLogs ?? []).map(
        (l) =>
          `[${new Date(l.ts).toLocaleTimeString()}] [${l.stage.toUpperCase()}] ${l.message}${l.detail ? ` — ${l.detail}` : ''}`
      );
      void navigator.clipboard?.writeText(lines.join('\n')).catch(() => {});
      this.showSyncFeedback('Debug logs copied');
    });

    const clearLogsBtn = document.createElement('button');
    clearLogsBtn.type = 'button';
    clearLogsBtn.className = 'll-icon-btn';
    clearLogsBtn.textContent = 'Clear';
    clearLogsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.callbacks.onClearDebugLogs?.();
    });

    logsActions.append(copyLogsBtn, clearLogsBtn);
    logsHead.append(logsTitle, logsActions);
    this.logsListEl = document.createElement('div');
    this.logsListEl.className = 'll-logs-list';
    this.logsDrawerEl.append(logsHead, this.logsListEl);

    // Quiet footer hint
    this.footerEl = document.createElement('div');
    this.footerEl.className = 'll-footer-hint';

    // Tucked Alt+Key Keyboard Shortcuts cheat-sheet panel (opened from More menu)
    this.shortcutsPanelEl = document.createElement('div');
    this.shortcutsPanelEl.className = 'll-shortcuts-panel ll-hidden';
    const scHead = document.createElement('div');
    scHead.className = 'll-shortcuts-head';
    const scTitle = document.createElement('span');
    scTitle.textContent = 'Keyboard Shortcuts (safe on YouTube)';
    const scClose = document.createElement('button');
    scClose.type = 'button';
    scClose.className = 'll-icon-btn';
    scClose.style.height = '22px';
    scClose.style.fontSize = '10.5px';
    scClose.textContent = 'Close';
    scClose.addEventListener('click', (e) => {
      e.stopPropagation();
      this.shortcutsPanelOpen = false;
      this.shortcutsBtn.dataset.active = 'false';
      this.shortcutsPanelEl.classList.add('ll-hidden');
      this.updateChromeAutoHide();
    });
    scHead.append(scTitle, scClose);

    const scGrid = document.createElement('div');
    scGrid.className = 'll-shortcuts-grid';
    const shortcutsList: Array<[string, string]> = [
      ['Show / Hide', 'Alt + L'],
      ['Loop line', 'Alt + P'],
      ['Speed slower', 'Alt + -'],
      ['Speed faster', 'Alt + ='],
      ['Reset 1x speed', 'Alt + 1'],
      ['Replay line', 'Alt + R'],
      ['Karaoke mode', 'Alt + K'],
      ['Subtitle Bar', 'Alt + B'],
      ['Edit lyrics', 'Alt + E'],
      ['Offset -0.5s / +0.5s', 'Alt + [ / ]'],
    ];
    for (const [desc, keys] of shortcutsList) {
      const row = document.createElement('div');
      row.className = 'll-shortcut-row';
      const label = document.createElement('span');
      label.textContent = desc;
      const kbd = document.createElement('span');
      kbd.className = 'll-kbd';
      kbd.textContent = keys;
      row.append(label, kbd);
      scGrid.appendChild(row);
    }
    this.shortcutsPanelEl.append(scHead, scGrid);

    // Tucked Practice panel (Loop line / A-B section + Playback speed) opened from More menu
    this.practicePanelEl = document.createElement('div');
    this.practicePanelEl.className = 'll-practice-panel ll-hidden';
    const prHead = document.createElement('div');
    prHead.className = 'll-shortcuts-head';
    const prTitle = document.createElement('span');
    prTitle.textContent = 'Practice · Loop & Speed';
    const prClose = document.createElement('button');
    prClose.type = 'button';
    prClose.className = 'll-icon-btn';
    prClose.style.height = '22px';
    prClose.style.fontSize = '10.5px';
    prClose.textContent = 'Close';
    prClose.addEventListener('click', (e) => {
      e.stopPropagation();
      this.togglePracticePanel(false);
    });
    prHead.append(prTitle, prClose);

    this.practiceSpeedRowEl = document.createElement('div');
    this.practiceSpeedRowEl.className = 'll-practice-row';
    const speedLabel = document.createElement('span');
    speedLabel.textContent = 'Speed';
    const speedGroup = document.createElement('div');
    speedGroup.className = 'll-practice-group';
    this.practiceSpeedButtons = PRACTICE_SPEED_PRESETS.map((rate) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'll-practice-btn';
      btn.textContent = formatPlaybackRate(rate);
      btn.title = `Set playback speed to ${formatPlaybackRate(rate)}`;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.applyPlaybackRate(rate);
      });
      speedGroup.appendChild(btn);
      return { rate, btn };
    });
    this.practiceSpeedRowEl.append(speedLabel, speedGroup);

    const loopRow = document.createElement('div');
    loopRow.className = 'll-practice-row';
    const loopLabel = document.createElement('span');
    loopLabel.textContent = 'Loop';
    const loopGroup = document.createElement('div');
    loopGroup.className = 'll-practice-group';

    this.practiceLoopLineBtn = document.createElement('button');
    this.practiceLoopLineBtn.type = 'button';
    this.practiceLoopLineBtn.className = 'll-practice-btn';
    this.practiceLoopLineBtn.textContent = 'Loop line';
    this.practiceLoopLineBtn.title = 'Loop the currently singing line (Alt+P)';
    this.practiceLoopLineBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleActiveLineLoop();
    });

    this.practiceSetABtn = document.createElement('button');
    this.practiceSetABtn.type = 'button';
    this.practiceSetABtn.className = 'll-practice-btn';
    this.practiceSetABtn.textContent = 'Loop start';
    this.practiceSetABtn.title = 'Mark the currently singing line as the start of a loop section';
    this.practiceSetABtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const idx = this.getCurrentLineIndex();
      if (idx < 0) return;
      this.practicePendingStartIndex = idx;
      if (this.practiceLoop) {
        this.setPracticeLoop(
          { startIndex: idx, endIndex: Math.max(idx, this.practiceLoop.endIndex) },
          true
        );
      } else {
        this.renderPracticeControls(
          computeLoopBounds(this.state.lines, this.practiceLoop, this.state.prefs.offsetMs)
        );
        this.showSyncFeedback(`Loop start set to line ${idx + 1} — play to chorus end and click Loop end`);
      }
    });

    this.practiceSetBBtn = document.createElement('button');
    this.practiceSetBBtn.type = 'button';
    this.practiceSetBBtn.className = 'll-practice-btn';
    this.practiceSetBBtn.textContent = 'Loop end';
    this.practiceSetBBtn.title = 'Mark the currently singing line as the end of the loop and start repeating';
    this.practiceSetBBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const idx = this.getCurrentLineIndex();
      if (idx < 0) return;
      const startIdx = this.practicePendingStartIndex ?? this.practiceLoop?.startIndex ?? Math.max(0, idx - 1);
      this.setPracticeLoop({ startIndex: startIdx, endIndex: idx }, true);
      const low = Math.min(startIdx, idx) + 1;
      const high = Math.max(startIdx, idx) + 1;
      this.showSyncFeedback(
        low === high ? `Looping line ${low}` : `Looping lines ${low}–${high}`
      );
    });

    this.practiceClearLoopBtn = document.createElement('button');
    this.practiceClearLoopBtn.type = 'button';
    this.practiceClearLoopBtn.className = 'll-practice-btn';
    this.practiceClearLoopBtn.textContent = 'Clear';
    this.practiceClearLoopBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.setPracticeLoop(null, false);
      this.showSyncFeedback('Loop cleared');
    });

    loopGroup.append(
      this.practiceLoopLineBtn,
      this.practiceSetABtn,
      this.practiceSetBBtn,
      this.practiceClearLoopBtn
    );
    loopRow.append(loopLabel, loopGroup);

    this.practiceStatusEl = document.createElement('div');
    this.practiceStatusEl.className = 'll-practice-status';
    this.practicePanelEl.append(prHead, this.practiceSpeedRowEl, loopRow, this.practiceStatusEl);

    // Compact status strip shown ONLY when a loop or non-1x speed is active while Practice panel is closed
    this.practiceStripEl = document.createElement('div');
    this.practiceStripEl.className = 'll-practice-strip ll-hidden';
    this.practiceStripTextEl = document.createElement('span');
    const stripActions = document.createElement('div');
    stripActions.className = 'll-practice-strip-actions';
    const stripOpenBtn = document.createElement('button');
    stripOpenBtn.type = 'button';
    stripOpenBtn.className = 'll-practice-btn';
    stripOpenBtn.style.height = '20px';
    stripOpenBtn.style.fontSize = '10px';
    stripOpenBtn.textContent = 'Practice';
    stripOpenBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.togglePracticePanel(true);
    });
    this.practiceStripClearBtn = document.createElement('button');
    this.practiceStripClearBtn.type = 'button';
    this.practiceStripClearBtn.className = 'll-practice-btn';
    this.practiceStripClearBtn.style.height = '20px';
    this.practiceStripClearBtn.style.fontSize = '10px';
    this.practiceStripClearBtn.textContent = 'Reset';
    this.practiceStripClearBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.setPracticeLoop(null, false);
      if (this.callbacks.onSetPlaybackRate && Math.abs((this.state.playbackRate ?? 1) - 1) > 0.02) {
        this.callbacks.onSetPlaybackRate(1);
      }
      this.showSyncFeedback('Practice reset (1x · loop off)');
    });
    stripActions.append(stripOpenBtn, this.practiceStripClearBtn);
    this.practiceStripEl.append(this.practiceStripTextEl, stripActions);

    const resizeE = document.createElement('div');
    resizeE.className = 'll-resize-handle ll-resize-e';
    resizeE.dataset.dir = 'e';
    resizeE.title = 'Drag to resize width';

    const resizeW = document.createElement('div');
    resizeW.className = 'll-resize-handle ll-resize-w';
    resizeW.dataset.dir = 'w';
    resizeW.title = 'Drag to resize width';

    const resizeS = document.createElement('div');
    resizeS.className = 'll-resize-handle ll-resize-s';
    resizeS.dataset.dir = 's';
    resizeS.title = 'Drag to resize height';

    const resizeSW = document.createElement('div');
    resizeSW.className = 'll-resize-handle ll-resize-sw';
    resizeSW.dataset.dir = 'sw';
    resizeSW.title = 'Drag corner to resize';

    const resizeSE = document.createElement('div');
    resizeSE.className = 'll-resize-handle ll-resize-se';
    resizeSE.dataset.dir = 'se';
    resizeSE.title = 'Drag to resize · Double-click to reset size';

    this.containerEl.append(
      this.autoHideHandleEl,
      this.headerEl,
      this.moreMenuEl,
      this.toolbarEl,
      this.syncPanelEl,
      this.displayPanelEl,
      this.practicePanelEl,
      this.practiceStripEl,
      this.shortcutsPanelEl,
      this.editBannerEl,
      this.tapBannerEl,
      this.wordPopoverEl,
      this.drawerEl,
      this.bodyEl,
      this.collapsedEl,
      this.logsDrawerEl,
      this.footerEl,
      resizeE,
      resizeW,
      resizeS,
      resizeSW,
      resizeSE
    );

    this.boundTapKeyHandler = (e: KeyboardEvent) => this.handleTapSyncKeydown(e);
    this.boundShortcutKeyHandler = (e: KeyboardEvent) => this.handleShortcutKeydown(e);
    window.addEventListener('keydown', this.boundShortcutKeyHandler, true);
    this.bindDragging();
    this.bindResizing([resizeE, resizeW, resizeS, resizeSW, resizeSE], resizeSE);
    this.containerEl.addEventListener('pointerenter', () => {
      this.isPointerInside = true;
      this.updateChromeAutoHide();
    });
    this.containerEl.addEventListener('pointerleave', () => {
      this.isPointerInside = false;
      if (this.hoverHintText) {
        this.hoverHintText = '';
        this.renderFooter();
      }
      this.updateChromeAutoHide();
    });
    const updateHoverHintFromTarget = (rawTarget: EventTarget | null) => {
      const el =
        rawTarget instanceof HTMLElement
          ? rawTarget.closest<HTMLElement>('[data-hint], button[title], select[title], label[title]')
          : null;
      const nextHint = el ? (el.dataset.hint || el.getAttribute('title') || '') : '';
      if (nextHint !== this.hoverHintText) {
        this.hoverHintText = nextHint;
        this.renderFooter();
      }
    };
    this.containerEl.addEventListener('pointerover', (e) => {
      updateHoverHintFromTarget(e.target);
    });
    this.containerEl.addEventListener('focusin', (e) => {
      this.isPointerInside = true;
      updateHoverHintFromTarget(e.target);
      this.updateChromeAutoHide();
    });
    this.containerEl.addEventListener('focusout', () => {
      window.setTimeout(() => {
        if (!this.containerEl.matches(':hover') && !this.shadowRoot.activeElement) {
          this.isPointerInside = false;
          if (this.hoverHintText) {
            this.hoverHintText = '';
            this.renderFooter();
          }
          this.updateChromeAutoHide();
        }
      }, 60);
    });
    this.shadowRoot.addEventListener('click', () => {
      if (this.moreMenuOpen) {
        this.closeMoreMenu();
      }
    });
    const pauseAutoScroll = () => {
      this.cancelSmoothScroll();
      this.userManualScrollUntil = Date.now() + 2600;
    };
    this.bodyEl.addEventListener('wheel', pauseAutoScroll, { passive: true });
    this.bodyEl.addEventListener('touchstart', pauseAutoScroll, { passive: true });
  }

  private handleShortcutKeydown(e: KeyboardEvent): void {
    if (!e.altKey || e.ctrlKey || e.metaKey) return;
    if (this.tapSyncActive) return;

    const pathTarget = (typeof e.composedPath === 'function' ? e.composedPath()[0] : e.target) as
      | HTMLElement
      | null;
    if (
      pathTarget &&
      (pathTarget.tagName === 'INPUT' ||
        pathTarget.tagName === 'TEXTAREA' ||
        pathTarget.tagName === 'SELECT' ||
        pathTarget.isContentEditable)
    ) {
      return;
    }

    const isVisible = this.hostEl.style.display !== 'none';

    if (e.code === 'KeyL') {
      if (this.callbacks.onToggleVisible) {
        e.preventDefault();
        e.stopPropagation();
        this.callbacks.onToggleVisible();
      }
      return;
    }

    // All other shortcuts require the overlay to be visible
    if (!isVisible) return;

    switch (e.code) {
      case 'KeyK': {
        e.preventDefault();
        e.stopPropagation();
        const nextIsKaraoke = (this.state.prefs.pronunciationStyle ?? 'standard') !== 'karaoke';
        this.callbacks.onUpdatePrefs({
          pronunciationStyle: nextIsKaraoke ? 'karaoke' : 'standard',
        });
        this.showSyncFeedback(
          nextIsKaraoke ? 'Karaoke sing-along mode on (Alt+K)' : 'Standard display (Alt+K)'
        );
        break;
      }
      case 'KeyB': {
        e.preventDefault();
        e.stopPropagation();
        const nextView = this.state.prefs.viewMode === 'subtitle' ? 'card' : 'subtitle';
        this.callbacks.onUpdatePrefs({ viewMode: nextView });
        this.showSyncFeedback(nextView === 'subtitle' ? 'Subtitle Bar mode' : 'Card mode');
        break;
      }
      case 'KeyE': {
        if (this.state.mode === 'lrc' && this.state.lines.length > 0 && this.callbacks.onSaveCustomTimings) {
          e.preventDefault();
          e.stopPropagation();
          this.toggleEditMode(!this.editModeActive);
        }
        break;
      }
      case 'BracketLeft': {
        if (this.state.mode === 'lrc') {
          e.preventDefault();
          e.stopPropagation();
          const nextMs = this.state.prefs.offsetMs - 500;
          this.callbacks.onUpdatePrefs({ offsetMs: nextMs });
          const sec = nextMs / 1000;
          this.showSyncFeedback(`Offset ${sec > 0 ? '+' : ''}${sec.toFixed(1)}s`);
        }
        break;
      }
      case 'BracketRight': {
        if (this.state.mode === 'lrc') {
          e.preventDefault();
          e.stopPropagation();
          const nextMs = this.state.prefs.offsetMs + 500;
          this.callbacks.onUpdatePrefs({ offsetMs: nextMs });
          const sec = nextMs / 1000;
          this.showSyncFeedback(`Offset ${sec > 0 ? '+' : ''}${sec.toFixed(1)}s`);
        }
        break;
      }
      case 'Digit0': {
        if (this.state.mode === 'lrc') {
          e.preventDefault();
          e.stopPropagation();
          this.callbacks.onUpdatePrefs({ offsetMs: 0 });
          this.showSyncFeedback('Timing offset reset to 0.0s');
        }
        break;
      }
      case 'KeyR': {
        if (this.state.mode === 'lrc' && this.state.lines.length > 0 && this.callbacks.onSeekToMs) {
          e.preventDefault();
          e.stopPropagation();
          const idx = findActiveLineIndex(
            this.state.lines,
            this.state.currentTimeMs,
            this.state.prefs.offsetMs
          );
          const targetLine = this.state.lines[idx >= 0 ? idx : 0];
          if (targetLine) {
            const seekMs = Math.max(0, targetLine.startTimeMs - this.state.prefs.offsetMs);
            this.callbacks.onSeekToMs(seekMs);
            this.showSyncFeedback(`Replaying line at ${formatTimestamp(targetLine.startTimeMs)}`);
          }
        }
        break;
      }
      case 'KeyP': {
        if (this.state.mode === 'lrc' && this.state.lines.length > 0 && this.callbacks.onSeekToMs) {
          e.preventDefault();
          e.stopPropagation();
          this.toggleActiveLineLoop();
        }
        break;
      }
      case 'Minus': {
        if (this.callbacks.onSetPlaybackRate) {
          e.preventDefault();
          e.stopPropagation();
          const next = stepPlaybackSpeed(this.state.playbackRate ?? 1, 'slower');
          this.applyPlaybackRate(next);
        }
        break;
      }
      case 'Equal': {
        if (this.callbacks.onSetPlaybackRate) {
          e.preventDefault();
          e.stopPropagation();
          const next = stepPlaybackSpeed(this.state.playbackRate ?? 1, 'faster');
          this.applyPlaybackRate(next);
        }
        break;
      }
      case 'Digit1': {
        if (this.callbacks.onSetPlaybackRate) {
          e.preventDefault();
          e.stopPropagation();
          this.applyPlaybackRate(1);
        }
        break;
      }
      default:
        break;
    }
  }

  private getCurrentLineIndex(): number {
    if (this.state.lines.length === 0) return -1;
    const idx = findActiveLineIndex(
      this.state.lines,
      this.state.currentTimeMs,
      this.state.prefs.offsetMs
    );
    return idx >= 0 ? idx : 0;
  }

  private togglePracticePanel(open: boolean): void {
    this.practicePanelOpen = open;
    this.practiceBtn.dataset.active = String(open);
    this.renderPracticeControls(
      computeLoopBounds(this.state.lines, this.practiceLoop, this.state.prefs.offsetMs)
    );
    this.updateChromeAutoHide();
  }

  private setPracticeLoop(range: PracticeLoopRange | null, seekImmediately = true): void {
    this.practiceLoop = range;
    this.practicePendingStartIndex = null;
    this.loopRepeatCount = 0;

    if (range && seekImmediately && this.callbacks.onSeekToMs) {
      const bounds = computeLoopBounds(this.state.lines, range, this.state.prefs.offsetMs);
      if (bounds) {
        this.lastLoopSeekAtMs = Date.now();
        this.callbacks.onSeekToMs(bounds.startMs);
      }
    }

    this.lastLinesSignature = '';
    this.update(this.state);
  }

  private toggleLineLoop(lineIndex: number): void {
    if (lineIndex < 0 || lineIndex >= this.state.lines.length) return;
    if (
      this.practiceLoop &&
      lineIndex >= this.practiceLoop.startIndex &&
      lineIndex <= this.practiceLoop.endIndex
    ) {
      this.setPracticeLoop(null, false);
      this.showSyncFeedback('Loop cleared');
      return;
    }
    this.setPracticeLoop({ startIndex: lineIndex, endIndex: lineIndex }, true);
    this.showSyncFeedback(`Looping line ${lineIndex + 1} (Alt+P to stop)`);
  }

  private toggleActiveLineLoop(): void {
    if (this.practiceLoop) {
      this.setPracticeLoop(null, false);
      this.showSyncFeedback('Loop cleared');
      return;
    }
    const idx = this.getCurrentLineIndex();
    if (idx >= 0) {
      this.setPracticeLoop({ startIndex: idx, endIndex: idx }, true);
      this.showSyncFeedback(`Looping line ${idx + 1} (Alt+P to stop)`);
    }
  }

  private extendLoopToLine(lineIndex: number): void {
    if (!this.practiceLoop || lineIndex < 0 || lineIndex >= this.state.lines.length) return;
    const startIndex = Math.min(this.practiceLoop.startIndex, lineIndex);
    const endIndex = Math.max(this.practiceLoop.startIndex, lineIndex);
    this.setPracticeLoop({ startIndex, endIndex }, true);
    this.showSyncFeedback(
      startIndex === endIndex
        ? `Looping line ${startIndex + 1}`
        : `Looping lines ${startIndex + 1}–${endIndex + 1}`
    );
  }

  private handleSmartSyncLine(lineIndex: number, line: AnnotatedLine): void {
    const trackKey = this.state.track?.cacheKey || this.state.track?.videoId || 'current';
    const actualTimeMs = this.state.currentTimeMs;

    if (
      this.syncAnchorA &&
      this.syncAnchorA.trackKey === trackKey &&
      this.callbacks.onSaveCustomTimings
    ) {
      const warp = computeTwoPointDriftWarp(this.state.lines, this.syncAnchorA.point, {
        lineIndex,
        lineStartMs: line.startTimeMs,
        actualTimeMs,
      });

      if (warp.appliedWarp && warp.updatedLines) {
        this.driftUndoSnapshot = {
          trackKey,
          lines: this.state.lines.map((l) => ({ ...l })),
          prevOffsetMs: this.state.prefs.offsetMs,
        };
        this.syncAnchorA = null;
        this.callbacks.onSaveCustomTimings(warp.updatedLines, {
          resetOffset: true,
          reason: 'drift-sync',
        });
        const sign = warp.driftPct > 0 ? '+' : '';
        this.showSyncFeedback(
          `Drift fixed (${sign}${warp.driftPct.toFixed(1)}% tempo) · saved (Undo in Sync)`
        );
        this.lastLinesSignature = '';
        this.update(this.state);
        return;
      }
    }

    const lockedOffsetMs = Math.round(line.startTimeMs - actualTimeMs);
    this.syncAnchorA = {
      trackKey,
      point: {
        lineIndex,
        lineStartMs: line.startTimeMs,
        actualTimeMs,
      },
    };
    this.callbacks.onUpdatePrefs({ offsetMs: lockedOffsetMs });
    const sec = lockedOffsetMs / 1000;
    const formatted = `${sec > 0 ? '+' : ''}${sec.toFixed(1)}s`;
    this.showSyncFeedback(
      `Synced (${formatted}) · if it drifts later, click "Fix drift here" on a later line`
    );
    this.lastLinesSignature = '';
    this.update(this.state);
  }

  private undoDriftCalibration(): void {
    const trackKey = this.state.track?.cacheKey || this.state.track?.videoId || 'current';
    if (!this.driftUndoSnapshot || this.driftUndoSnapshot.trackKey !== trackKey) return;
    const snap = this.driftUndoSnapshot;
    this.driftUndoSnapshot = null;
    this.syncAnchorA = null;
    this.callbacks.onSaveCustomTimings?.(snap.lines, {
      resetOffset: false,
      reason: 'drift-sync',
    });
    this.callbacks.onUpdatePrefs({ offsetMs: snap.prevOffsetMs });
    this.showSyncFeedback('Reverted 2-point drift calibration');
    this.lastLinesSignature = '';
    this.update(this.state);
  }

  private applyPlaybackRate(rate: number): void {
    if (!this.callbacks.onSetPlaybackRate) return;
    this.callbacks.onSetPlaybackRate(rate);
    this.showSyncFeedback(`Playback speed ${formatPlaybackRate(rate)}`);
  }

  private renderPracticeControls(loopBounds: PracticeLoopBounds | null): void {
    const rate = this.state.playbackRate ?? 1;
    const isSlowOrFast = Math.abs(rate - 1) > 0.02;
    const hasSpeedControl = Boolean(this.callbacks.onSetPlaybackRate);
    const canLoop =
      this.state.mode === 'lrc' &&
      this.state.lines.length > 0 &&
      Boolean(this.callbacks.onSeekToMs);
    const isPracticeActive = Boolean(loopBounds) || isSlowOrFast;

    this.practiceSpeedRowEl.classList.toggle('ll-hidden', !hasSpeedControl);
    for (const item of this.practiceSpeedButtons) {
      item.btn.dataset.active = String(Math.abs(rate - item.rate) <= 0.02);
      item.btn.disabled = !hasSpeedControl;
    }

    this.practiceLoopLineBtn.disabled = !canLoop;
    this.practiceLoopLineBtn.dataset.active = String(Boolean(loopBounds));
    this.practiceLoopLineBtn.textContent = loopBounds ? 'Stop loop' : 'Loop line';
    this.practiceSetABtn.disabled = !canLoop;
    this.practiceSetABtn.dataset.active = String(this.practicePendingStartIndex !== null);
    this.practiceSetBBtn.disabled = !canLoop;
    this.practiceClearLoopBtn.classList.toggle(
      'll-hidden',
      !loopBounds && this.practicePendingStartIndex === null
    );

    if (loopBounds) {
      const rangeLabel =
        loopBounds.startIndex === loopBounds.endIndex
          ? `Line ${loopBounds.startIndex + 1}`
          : `Lines ${loopBounds.startIndex + 1}–${loopBounds.endIndex + 1}`;
      const repeatSuffix = this.loopRepeatCount > 0 ? ` · ${this.loopRepeatCount}×` : '';
      this.practiceStatusEl.textContent = `Looping ${rangeLabel} (${formatTimestamp(loopBounds.startMs)} – ${formatTimestamp(loopBounds.endMs)})${repeatSuffix} · Speed ${formatPlaybackRate(rate)}`;
    } else if (this.practicePendingStartIndex !== null) {
      this.practiceStatusEl.textContent = `Loop start set at line ${this.practicePendingStartIndex + 1} — click Loop end (or hover a line → Loop to here) to repeat that section.`;
    } else {
      this.practiceStatusEl.textContent =
        'Hover any lyric line and click ↻ Loop, or press Alt+P to repeat the current line.';
    }

    const menuBadges: string[] = [];
    if (isSlowOrFast) menuBadges.push(formatPlaybackRate(rate));
    if (loopBounds) menuBadges.push('Loop');
    this.practiceBtn.textContent =
      menuBadges.length > 0
        ? `Practice (${menuBadges.join(' · ')})`
        : 'Practice (Loop & Speed)';
    this.practiceBtn.dataset.active = String(this.practicePanelOpen || isPracticeActive);

    const isSubtitleBar = this.state.prefs.viewMode === 'subtitle';
    const isCollapsedCard = this.state.prefs.collapsed && !isSubtitleBar;
    this.practicePanelEl.classList.toggle('ll-hidden', !this.practicePanelOpen || isCollapsedCard);

    const showStrip = isPracticeActive && !this.practicePanelOpen && !isCollapsedCard;
    this.practiceStripEl.classList.toggle('ll-hidden', !showStrip);
    if (showStrip) {
      const parts: string[] = [];
      if (loopBounds) {
        const rangeLabel =
          loopBounds.startIndex === loopBounds.endIndex
            ? `↻ L${loopBounds.startIndex + 1}`
            : `↻ L${loopBounds.startIndex + 1}–${loopBounds.endIndex + 1}`;
        parts.push(
          this.loopRepeatCount > 0 ? `${rangeLabel} (${this.loopRepeatCount}×)` : rangeLabel
        );
      }
      if (isSlowOrFast) {
        parts.push(`Speed ${formatPlaybackRate(rate)}`);
      }
      this.practiceStripTextEl.textContent = parts.join(' · ');
    }
  }

  private closeMoreMenu(): void {
    this.moreMenuOpen = false;
    this.moreBtn.dataset.active = 'false';
    this.moreMenuEl.classList.add('ll-hidden');
    this.updateChromeAutoHide();
  }

  private updateChromeAutoHide(): void {
    const autoHideEnabled = this.state.prefs.autoHideControls !== false;
    const isSubtitleBar = this.state.prefs.viewMode === 'subtitle';
    const hasOpenPanel =
      this.displayPanelOpen ||
      this.syncPanelOpen ||
      this.practicePanelOpen ||
      this.shortcutsPanelOpen ||
      this.moreMenuOpen ||
      this.matchDrawerOpen ||
      this.tapSyncActive ||
      this.editModeActive ||
      this.wordPopoverOpen ||
      Boolean(this.state.prefs.showLogs);
    const hasContent = this.state.lines.length > 0 && !this.state.isLoading;
    const shouldHide =
      autoHideEnabled &&
      hasContent &&
      !isSubtitleBar &&
      !this.state.prefs.collapsed &&
      !this.isPointerInside &&
      !this.isDragging &&
      !this.isResizing &&
      !hasOpenPanel;
    this.containerEl.classList.toggle('ll-chrome-hidden', shouldHide);
  }

  private toggleEditMode(open: boolean, targetLineId?: string | null): void {
    if (open && this.tapSyncActive) {
      this.cancelTapSync();
    }
    this.editModeActive = open;
    this.editingLineId = open ? (targetLineId ?? this.editingLineId) : null;
    this.editBtn.dataset.active = String(open);
    this.editBannerEl.classList.toggle('ll-hidden', !open);
    this.lastLinesSignature = '';
    this.update(this.state);
  }

  private parseTimestampInput(raw: string, fallbackMs: number): number {
    const clean = raw.trim().replace(/^\[|\]$/g, '');
    if (!clean) return fallbackMs;
    const mmss = clean.match(/^(\d{1,3}):(\d{1,2})(?:[.,](\d{1,3}))?$/);
    if (mmss) {
      const mins = Number(mmss[1]);
      const secs = Number(mmss[2]);
      const frac = mmss[3] ? Number(mmss[3].padEnd(3, '0').slice(0, 3)) : 0;
      if (Number.isFinite(mins) && Number.isFinite(secs) && Number.isFinite(frac)) {
        return Math.max(0, mins * 60000 + secs * 1000 + frac);
      }
    }
    const rawSec = Number(clean);
    if (Number.isFinite(rawSec) && rawSec >= 0) {
      return Math.round(rawSec * 1000);
    }
    return fallbackMs;
  }

  private computeAutoPronunciation(text: string): string {
    const trimmed = text.trim();
    if (!trimmed) return '';
    const ko = romanizeKoreanLine(trimmed);
    if (ko) return ko;
    const ja = romanizeJapaneseKanaLine(trimmed);
    if (ja) return ja;
    const zh = generateLocalPinyinLine(trimmed);
    if (zh) return zh;
    return '';
  }

  private updateEditUndoButton(): void {
    const count = this.editUndoStack.length;
    this.editUndoBtn.disabled = count === 0;
    this.editUndoBtn.textContent = count > 0 ? `Undo (${count})` : 'Undo';
    this.editUndoBtn.style.opacity = count > 0 ? '1' : '0.45';
  }

  private undoLastEdit(): void {
    if (this.editUndoStack.length === 0) return;
    const previous = this.editUndoStack.pop()!;
    this.editingLineId = null;
    this.updateEditUndoButton();
    this.commitEditedLines(previous, 'Reverted last lyric edit', { recordUndo: false });
  }

  private commitEditedLines(
    updatedLines: AnnotatedLine[],
    feedback: string,
    options?: { recordUndo?: boolean }
  ): void {
    const trackKey = this.state.track?.cacheKey ?? '';
    if (trackKey !== this.lastUndoTrackKey) {
      this.editUndoStack = [];
      this.lastUndoTrackKey = trackKey;
    }
    if (options?.recordUndo !== false && this.state.lines.length > 0) {
      const snapshot = this.state.lines.map((l) => ({ ...l }));
      this.editUndoStack.push(snapshot);
      if (this.editUndoStack.length > 20) {
        this.editUndoStack.shift();
      }
      this.updateEditUndoButton();
    }

    const sorted = [...updatedLines].sort((a, b) => a.startTimeMs - b.startTimeMs);
    this.state = {
      ...this.state,
      lines: sorted,
    };
    this.callbacks.onSaveCustomTimings?.(sorted, { resetOffset: false, reason: 'edit' });
    this.showSyncFeedback(feedback);
    this.lastLinesSignature = '';
    this.update(this.state);
  }

  private addNewLineAtCurrentTime(): void {
    const nowMs = Math.max(0, Math.round(this.state.currentTimeMs + this.state.prefs.offsetMs));
    const newLine: AnnotatedLine = {
      id: `edited-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      startTimeMs: nowMs,
      original: '',
      pronunciation: '',
      translation: '',
      isFinal: true,
    };
    const next = [...this.state.lines, newLine].sort((a, b) => a.startTimeMs - b.startTimeMs);
    this.editingLineId = newLine.id;
    this.commitEditedLines(next, `Added new line at ${formatTimestamp(nowMs)}`);
  }

  private insertLineBelow(afterIndex: number): void {
    const current = this.state.lines[afterIndex];
    const nextExisting = this.state.lines[afterIndex + 1];
    const newStartMs = current
      ? nextExisting && nextExisting.startTimeMs > current.startTimeMs
        ? Math.round((current.startTimeMs + nextExisting.startTimeMs) / 2)
        : current.startTimeMs + 2500
      : Math.max(0, Math.round(this.state.currentTimeMs + this.state.prefs.offsetMs));

    const newLine: AnnotatedLine = {
      id: `edited-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      startTimeMs: newStartMs,
      original: '',
      pronunciation: '',
      translation: '',
      isFinal: true,
    };
    const next = [...this.state.lines, newLine].sort((a, b) => a.startTimeMs - b.startTimeMs);
    this.editingLineId = newLine.id;
    this.commitEditedLines(next, `Inserted new line at ${formatTimestamp(newStartMs)}`);
  }

  private startTapSync(): void {
    if (this.state.lines.length === 0) return;
    this.tapSyncActive = true;
    this.tapSyncCursor = 0;
    this.tapDraftTimestamps = this.state.lines.map((l) => l.startTimeMs);
    this.tapSyncBtn.dataset.active = 'true';
    this.tapBannerEl.classList.remove('ll-hidden');
    window.addEventListener('keydown', this.boundTapKeyHandler, true);
    this.updateTapSyncBanner();
    this.lastLinesSignature = '';
    this.update(this.state);
  }

  private cancelTapSync(): void {
    this.tapSyncActive = false;
    this.tapDraftTimestamps = [];
    this.tapSyncBtn.dataset.active = 'false';
    this.tapBannerEl.classList.add('ll-hidden');
    window.removeEventListener('keydown', this.boundTapKeyHandler, true);
    this.lastLinesSignature = '';
    this.update(this.state);
  }

  private undoTapSync(): void {
    if (!this.tapSyncActive || this.tapSyncCursor <= 0) return;
    this.tapSyncCursor -= 1;
    this.updateTapSyncBanner();
    this.lastLinesSignature = '';
    this.update(this.state);
  }

  private saveTapSync(): void {
    if (!this.tapSyncActive) return;
    const updated: AnnotatedLine[] = this.state.lines.map((line, i) => ({
      ...line,
      startTimeMs: this.tapDraftTimestamps[i] ?? line.startTimeMs,
    }));
    this.cancelTapSync();
    this.callbacks.onSaveCustomTimings?.(updated, { resetOffset: true, reason: 'tap-sync' });
    this.showSyncFeedback(`Saved custom timestamps for ${updated.length} lines`);
  }

  private updateTapSyncBanner(): void {
    const total = this.state.lines.length;
    const idx = Math.min(this.tapSyncCursor + 1, total);
    this.tapBannerTextEl.textContent =
      this.tapSyncCursor >= total
        ? `All ${total} lines stamped! Click Save to lock timing.`
        : `Tap SPACE for line ${idx}/${total} · Backspace undo · Esc cancel`;
  }

  private handleTapSyncKeydown(e: KeyboardEvent): void {
    if (!this.tapSyncActive) return;
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;

    if (e.code === 'Space') {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      if (this.tapSyncCursor < this.state.lines.length) {
        this.tapDraftTimestamps[this.tapSyncCursor] = Math.max(
          0,
          Math.round(this.state.currentTimeMs)
        );
        this.tapSyncCursor += 1;
        this.updateTapSyncBanner();
        this.lastLinesSignature = '';
        this.update(this.state);
      }
    } else if (e.key === 'Backspace') {
      e.preventDefault();
      e.stopPropagation();
      this.undoTapSync();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.cancelTapSync();
    }
  }

  private tokenizeLineForWords(text: string): Array<{ text: string; clickable: boolean }> {
    if (!this.wordSegmenter) {
      const IntlAny = Intl as unknown as {
        Segmenter?: new (
          locale?: string,
          opts?: { granularity: 'word' }
        ) => { segment: (input: string) => Iterable<{ segment: string; isWordLike?: boolean }> };
      };
      if (typeof IntlAny.Segmenter === 'function') {
        try {
          this.wordSegmenter = new IntlAny.Segmenter(undefined, { granularity: 'word' });
        } catch {
          this.wordSegmenter = null;
        }
      }
    }
    if (this.wordSegmenter) {
      try {
        const out: Array<{ text: string; clickable: boolean }> = [];
        for (const seg of this.wordSegmenter.segment(text)) {
          out.push({
            text: seg.segment,
            clickable: Boolean(seg.isWordLike && seg.segment.trim().length > 0),
          });
        }
        return out;
      } catch {
        // Fallback below
      }
    }
    return text.split(/(\s+)/).map((tok) => ({
      text: tok,
      clickable: tok.trim().length > 0 && /[\p{L}\p{N}]/u.test(tok),
    }));
  }

  private async openWordLookup(word: string, lineText: string): Promise<void> {
    const cleanWord = word.trim();
    if (!cleanWord) return;
    this.wordPopoverOpen = true;
    this.wordPopoverEl.classList.remove('ll-hidden');
    const cacheKey = `${cleanWord}::${this.state.prefs.targetLanguage}::${lineText}`;

    const cached = this.wordLookupCache.get(cacheKey);
    if (cached) {
      this.renderWordPopover(cached);
      return;
    }

    const instantReading = generateLocalPinyinLine(cleanWord);
    const seq = ++this.wordPopoverSeq;
    this.renderWordPopover(
      {
        word: cleanWord,
        reading: instantReading || '...',
        partOfSpeech: '',
        literalMeaning: this.callbacks.onLookupWord
          ? 'Looking up contextual meaning...'
          : 'Click lookup unavailable in this mode',
        contextualMeaning: '',
      },
      Boolean(this.callbacks.onLookupWord)
    );

    if (!this.callbacks.onLookupWord) return;

    try {
      const result = await this.callbacks.onLookupWord({ word: cleanWord, line: lineText });
      if (seq !== this.wordPopoverSeq) return;
      if (this.wordLookupCache.size >= 200) {
        const oldestKey = this.wordLookupCache.keys().next().value;
        if (oldestKey !== undefined) this.wordLookupCache.delete(oldestKey);
      }
      this.wordLookupCache.set(cacheKey, result);
      this.renderWordPopover(result);
    } catch (err) {
      if (seq !== this.wordPopoverSeq) return;
      this.renderWordPopover({
        word: cleanWord,
        reading: instantReading,
        partOfSpeech: 'Error',
        literalMeaning: err instanceof Error ? err.message : 'Word lookup failed.',
        contextualMeaning: '',
      });
    }
  }

  private renderWordPopover(data: WordBreakdown, isLoading = false): void {
    this.wordPopoverEl.textContent = '';

    const head = document.createElement('div');
    head.className = 'll-word-pop-head';

    const left = document.createElement('div');
    const term = document.createElement('span');
    term.className = 'll-word-pop-term';
    term.textContent = data.word;
    left.appendChild(term);

    if (data.reading) {
      const reading = document.createElement('span');
      reading.className = 'll-word-pop-reading';
      reading.textContent = data.reading;
      left.appendChild(reading);
    }
    if (data.partOfSpeech) {
      const pos = document.createElement('span');
      pos.className = 'll-word-pop-pos';
      pos.textContent = `· ${data.partOfSpeech}`;
      left.appendChild(pos);
    }

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'll-icon-btn';
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.wordPopoverOpen = false;
      this.wordPopoverEl.classList.add('ll-hidden');
    });

    head.append(left, closeBtn);
    this.wordPopoverEl.appendChild(head);

    const body = document.createElement('div');
    body.className = 'll-word-pop-body';
    if (isLoading) {
      body.style.color = '#94A3B8';
      body.textContent = data.literalMeaning;
    } else {
      body.textContent = data.contextualMeaning
        ? `${data.literalMeaning} — ${data.contextualMeaning}`
        : data.literalMeaning;
    }
    this.wordPopoverEl.appendChild(body);

    if (data.grammarNote && !isLoading) {
      const note = document.createElement('div');
      note.className = 'll-word-pop-note';
      note.textContent = data.grammarNote;
      this.wordPopoverEl.appendChild(note);
    }
  }

  private renderLogsDrawer(): void {
    const show = Boolean(this.state.prefs.showLogs);
    this.logsBtn.dataset.active = String(show);
    this.logsDrawerEl.classList.toggle('ll-hidden', !show);
    if (!show) return;

    const logs = this.state.debugLogs ?? [];
    const sig = `${logs.length}:${logs[logs.length - 1]?.id ?? ''}`;
    if (sig === this.lastLogsSignature) return;
    this.lastLogsSignature = sig;

    this.logsListEl.textContent = '';
    if (logs.length === 0) {
      const empty = document.createElement('div');
      empty.style.color = '#64748B';
      empty.textContent = 'No events yet — load a song or start Live Capture to inspect audio RMS, Gemini chunks, and sync traces.';
      this.logsListEl.appendChild(empty);
      return;
    }

    for (const entry of logs.slice(-60)) {
      const row = document.createElement('div');
      row.className = 'll-log-row';

      const ts = document.createElement('span');
      ts.className = 'll-log-ts';
      const d = new Date(entry.ts);
      ts.textContent = d.toTimeString().slice(0, 8);

      const stage = document.createElement('span');
      stage.className = `ll-log-stage ll-log-stage-${entry.stage}`;
      stage.textContent = entry.stage;

      const msgWrap = document.createElement('span');
      msgWrap.className = `ll-log-msg-${entry.level}`;
      msgWrap.textContent = entry.message;

      if (entry.detail) {
        const det = document.createElement('span');
        det.className = 'll-log-detail';
        det.textContent = `(${entry.detail})`;
        msgWrap.appendChild(det);
      }

      row.append(ts, stage, msgWrap);
      this.logsListEl.appendChild(row);
    }

    this.logsListEl.scrollTop = this.logsListEl.scrollHeight;
  }

  private toggleMatchDrawer(open: boolean): void {
    this.matchDrawerOpen = open;
    this.matchesBtn.dataset.active = String(open);
    this.drawerEl.classList.toggle('ll-hidden', !open);
    if (open) {
      if (!this.drawerInputEl.value && this.state.searchQueryHint) {
        this.drawerInputEl.value = this.state.searchQueryHint;
      }
      this.lastDrawerSignature = '';
      this.renderMatchDrawer();
      window.setTimeout(() => this.drawerInputEl.focus(), 20);
    }
  }

  private async runManualDrawerSearch(): Promise<void> {
    const q = this.drawerInputEl.value.trim();
    if (!q || !this.callbacks.onManualSearchLrclib) return;
    this.isSearchingManual = true;
    this.lastDrawerSignature = '';
    this.renderMatchDrawer();
    try {
      const results = await this.callbacks.onManualSearchLrclib(q);
      this.manualCandidates = results;
    } catch {
      this.manualCandidates = [];
    } finally {
      this.isSearchingManual = false;
      this.lastDrawerSignature = '';
      this.renderMatchDrawer();
    }
  }

  private renderMatchDrawer(): void {
    if (!this.matchDrawerOpen) return;
    const list = this.manualCandidates ?? this.state.candidates ?? [];
    const currentId = this.state.track?.lrclibId;
    const hasAiVideo = Boolean(this.callbacks.onTranscribeYouTubeVideo);
    const sig = `${this.isSearchingManual}:${currentId ?? ''}:${hasAiVideo}:${this.state.track?.provider ?? ''}:${list.map((c) => c.id).join(',')}`;
    if (sig === this.lastDrawerSignature) return;
    this.lastDrawerSignature = sig;

    this.drawerListEl.textContent = '';

    if (hasAiVideo) {
      const aiRow = document.createElement('button');
      aiRow.type = 'button';
      aiRow.className = 'll-match-item';
      if (this.state.track?.provider === 'youtube-ai') {
        aiRow.dataset.current = 'true';
      }

      const top = document.createElement('div');
      top.className = 'll-match-top';

      const title = document.createElement('span');
      title.className = 'll-match-title';
      title.style.color = '#FBBF24';
      title.textContent = 'AI Transcribe Full YouTube Video';

      const meta = document.createElement('span');
      meta.className = 'll-match-meta ll-match-meta-synced';
      meta.textContent = 'Gemini Multimodal · Synced';

      top.append(title, meta);
      const preview = document.createElement('div');
      preview.className = 'll-match-preview';
      preview.textContent =
        'Best for covers, mashups, remixes, bilingual tracks, or songs missing from LRCLIB / Kugou / NetEase.';
      aiRow.append(top, preview);
      aiRow.addEventListener('click', () => {
        this.toggleMatchDrawer(false);
        this.callbacks.onTranscribeYouTubeVideo?.();
      });
      this.drawerListEl.appendChild(aiRow);
    }

    if (this.isSearchingManual) {
      const msg = document.createElement('div');
      msg.className = 'll-match-preview';
      msg.style.padding = '8px 4px';
      msg.style.color = '#FBBF24';
      msg.textContent = 'Searching LRCLIB for matching versions...';
      this.drawerListEl.appendChild(msg);
      return;
    }

    if (list.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'll-match-preview';
      empty.style.padding = '8px 4px';
      empty.textContent = 'Type the original song title (e.g. Chinese / Japanese / Korean title) and press Search.';
      this.drawerListEl.appendChild(empty);
      return;
    }

    for (const cand of list) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'll-match-item';
      if (currentId && cand.id === currentId) {
        btn.dataset.current = 'true';
      }

      const top = document.createElement('div');
      top.className = 'll-match-top';

      const title = document.createElement('span');
      title.className = 'll-match-title';
      title.textContent = cand.artistName
        ? `${cand.trackName} — ${cand.artistName}`
        : cand.trackName;

      const meta = document.createElement('span');
      meta.className = 'll-match-meta';
      const metaChunks: string[] = [];
      const providerLabel =
        cand.provider === 'kugou'
          ? 'Kugou'
          : cand.provider === 'netease'
            ? 'NetEase'
            : 'LRCLIB';
      metaChunks.push(providerLabel);
      if (cand.duration && cand.duration > 0) {
        metaChunks.push(formatTimestamp(cand.duration * 1000));
      }
      if (typeof cand.durationDeltaSec === 'number') {
        metaChunks.push(`Δ${cand.durationDeltaSec}s`);
      }
      const isSynced = cand.isSynced ?? Boolean(cand.syncedLyrics);
      if (isSynced) {
        meta.classList.add('ll-match-meta-synced');
      }
      metaChunks.push(isSynced ? 'Synced' : 'Plain');
      meta.textContent = metaChunks.join(' · ');

      top.append(title, meta);
      btn.appendChild(top);

      if (cand.previewLine) {
        const preview = document.createElement('div');
        preview.className = 'll-match-preview';
        preview.textContent = cand.previewLine;
        btn.appendChild(preview);
      }

      btn.addEventListener('click', () => {
        this.toggleMatchDrawer(false);
        this.callbacks.onSelectCandidate?.(cand);
      });

      this.drawerListEl.appendChild(btn);
    }
  }

  private showSyncFeedback(text: string): void {
    this.syncFeedbackText = text;
    if (this.syncFeedbackTimer) window.clearTimeout(this.syncFeedbackTimer);
    this.syncFeedbackTimer = window.setTimeout(() => {
      this.syncFeedbackText = '';
      this.renderFooter();
    }, 3200);
    this.renderFooter();
  }

  private renderFooter(): void {
    const { mode, currentTimeMs, lines } = this.state;
    this.footerEl.textContent = '';
    const leftHint = document.createElement('span');
    if (this.syncFeedbackText) {
      leftHint.className = 'll-footer-status';
      leftHint.textContent = this.syncFeedbackText;
    } else if (this.hoverHintText) {
      leftHint.className = 'll-footer-hover';
      leftHint.textContent = this.hoverHintText;
    } else {
      leftHint.textContent =
        mode === 'lrc'
          ? 'Click any word for meaning · Click a line to jump · Hover any button for help'
          : 'Listening to tab audio · Lyrics appear live as vocals are heard';
    }
    const rightHint = document.createElement('span');
    rightHint.style.fontFamily = '"JetBrains Mono", ui-monospace, monospace';
    rightHint.style.fontVariantNumeric = 'tabular-nums';
    rightHint.style.flexShrink = '0';
    rightHint.textContent =
      mode === 'lrc'
        ? `${formatTimestamp(currentTimeMs)} · ${lines.length} lines`
        : `${formatTimestamp(currentTimeMs)} · ${lines.length} lines`;
    this.footerEl.append(leftHint, rightHint);
  }

  private makeToggleBtn(label: string, onClick: () => void): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'll-toggle-btn';
    btn.textContent = label;
    btn.addEventListener('click', onClick);
    return btn;
  }

  private bindDragging(): void {
    this.headerEl.addEventListener('pointerdown', (e: PointerEvent) => {
      if ((e.target as HTMLElement).closest('button')) return;
      this.isDragging = true;
      this.headerEl.setPointerCapture(e.pointerId);
      const pos = this.state.prefs.position;
      this.dragOffset = {
        x: e.clientX - pos.x,
        y: e.clientY - pos.y,
      };
    });

    this.headerEl.addEventListener('pointermove', (e: PointerEvent) => {
      if (!this.isDragging) return;
      const bounds = this.boundsContainer
        ? this.boundsContainer.getBoundingClientRect()
        : { width: window.innerWidth, height: window.innerHeight };
      const cardRect = this.containerEl.getBoundingClientRect();
      const maxX = Math.max(8, bounds.width - cardRect.width - 8);
      const maxY = Math.max(8, bounds.height - cardRect.height - 8);
      const nextX = Math.max(8, Math.min(maxX, Math.round(e.clientX - this.dragOffset.x)));
      const nextY = Math.max(8, Math.min(maxY, Math.round(e.clientY - this.dragOffset.y)));

      this.containerEl.style.transform = `translate3d(${nextX}px, ${nextY}px, 0)`;
      this.state.prefs.position = { x: nextX, y: nextY };
    });

    const endDrag = (e: PointerEvent) => {
      if (!this.isDragging) return;
      this.isDragging = false;
      try {
        this.headerEl.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
      this.callbacks.onUpdatePrefs({ position: { ...this.state.prefs.position } });
    };

    this.headerEl.addEventListener('pointerup', endDrag);
    this.headerEl.addEventListener('pointercancel', endDrag);
  }

  private bindResizing(handles: HTMLDivElement[], cornerSE: HTMLDivElement): void {
    const getBounds = () =>
      this.boundsContainer
        ? this.boundsContainer.getBoundingClientRect()
        : { width: window.innerWidth, height: window.innerHeight };

    cornerSE.addEventListener('dblclick', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.state.prefs.size = undefined;
      this.containerEl.style.width = '';
      this.bodyEl.style.height = '';
      this.bodyEl.style.maxHeight = '';
      this.bodyEl.style.minHeight = '';
      this.bodyEl.style.overflowY = '';
      this.callbacks.onUpdatePrefs({ size: undefined });
      this.showSyncFeedback('Overlay size reset to default');
    });

    for (const handle of handles) {
      handle.addEventListener('pointerdown', (e: PointerEvent) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        const dir = handle.dataset.dir as 'e' | 'w' | 's' | 'se' | 'sw';
        const isSubtitleBar = this.state.prefs.viewMode === 'subtitle';
        const rect = this.containerEl.getBoundingClientRect();
        const bodyRect = this.bodyEl.getBoundingClientRect();

        this.isResizing = true;
        this.containerEl.classList.add('ll-resizing');
        handle.setPointerCapture(e.pointerId);
        this.resizeState = {
          dir,
          startClientX: e.clientX,
          startClientY: e.clientY,
          startWidth: Math.round(rect.width) || (isSubtitleBar ? 820 : 620),
          startBodyHeight:
            Math.round(bodyRect.height) || this.state.prefs.size?.bodyHeight || 276,
          startPosX: this.state.prefs.position.x,
          isSubtitleBar,
          movedLeftEdge: false,
        };
        this.updateChromeAutoHide();
      });

      handle.addEventListener('pointermove', (e: PointerEvent) => {
        if (!this.isResizing || !this.resizeState) return;
        const st = this.resizeState;
        const dx = e.clientX - st.startClientX;
        const dy = e.clientY - st.startClientY;
        const bounds = getBounds();

        const prevSize = this.state.prefs.size ?? {
          width: st.isSubtitleBar ? 620 : st.startWidth,
          bodyHeight: st.startBodyHeight,
        };
        const nextSize: NonNullable<OverlayPreferences['size']> = { ...prevSize };

        if (st.isSubtitleBar) {
          const deltaSym = st.dir === 'e' ? dx * 2 : -dx * 2;
          const maxBarWidth = Math.max(380, Math.min(1200, Math.round(bounds.width - 24)));
          const nextBarWidth = Math.max(380, Math.min(maxBarWidth, Math.round(st.startWidth + deltaSym)));
          nextSize.barWidth = nextBarWidth;
          this.containerEl.style.width = `${nextBarWidth}px`;
        } else {
          if (st.dir === 'e' || st.dir === 'se') {
            const maxW = Math.max(340, Math.min(1100, Math.round(bounds.width - st.startPosX - 8)));
            const nextW = Math.max(340, Math.min(maxW, Math.round(st.startWidth + dx)));
            nextSize.width = nextW;
            this.containerEl.style.width = `${nextW}px`;
          } else if (st.dir === 'w' || st.dir === 'sw') {
            const rightEdge = st.startPosX + st.startWidth;
            const maxW = Math.max(340, Math.min(1100, Math.round(rightEdge - 8)));
            const nextW = Math.max(340, Math.min(maxW, Math.round(st.startWidth - dx)));
            const nextX = Math.max(8, Math.round(rightEdge - nextW));
            nextSize.width = nextW;
            st.movedLeftEdge = true;
            this.state.prefs.position = { ...this.state.prefs.position, x: nextX };
            this.containerEl.style.width = `${nextW}px`;
            this.containerEl.style.transform = `translate3d(${nextX}px, ${this.state.prefs.position.y}px, 0)`;
          }

          if (st.dir === 's' || st.dir === 'se' || st.dir === 'sw') {
            const maxH = Math.max(140, Math.min(720, Math.round(bounds.height - 110)));
            const nextH = Math.max(140, Math.min(maxH, Math.round(st.startBodyHeight + dy)));
            nextSize.bodyHeight = nextH;
            const useFocusStage =
              (this.state.prefs.transitionStyle ?? 'glide') === 'focus' &&
              !this.editModeActive &&
              !this.tapSyncActive;
            if (useFocusStage) {
              this.bodyEl.style.minHeight = `${nextH}px`;
              this.bodyEl.style.maxHeight = `${nextH}px`;
              this.bodyEl.style.height = '';
              this.bodyEl.style.overflowY = 'auto';
            } else {
              this.bodyEl.style.height = `${nextH}px`;
              this.bodyEl.style.maxHeight = `${nextH}px`;
              this.bodyEl.style.minHeight = '';
              this.bodyEl.style.overflowY = '';
            }
          }
        }

        this.state.prefs.size = nextSize;
      });

      const endResize = (e: PointerEvent) => {
        if (!this.isResizing || !this.resizeState) return;
        const st = this.resizeState;
        this.isResizing = false;
        this.resizeState = null;
        this.containerEl.classList.remove('ll-resizing');
        try {
          handle.releasePointerCapture(e.pointerId);
        } catch {
          // Ignore
        }
        const partial: Partial<OverlayPreferences> = {
          size: this.state.prefs.size ? { ...this.state.prefs.size } : undefined,
        };
        if (st.movedLeftEdge) {
          partial.position = { ...this.state.prefs.position };
        }
        this.callbacks.onUpdatePrefs(partial);
        this.updateChromeAutoHide();
      };

      handle.addEventListener('pointerup', endResize);
      handle.addEventListener('pointercancel', endResize);
    }
  }

  private applyOverlaySize(
    prefs: OverlayPreferences,
    isSubtitleBar: boolean,
    isCollapsed: boolean,
    useFocusStage: boolean,
    hasLines: boolean
  ): void {
    const sz = prefs.size;
    if (isSubtitleBar) {
      this.containerEl.style.width = sz?.barWidth
        ? `min(${sz.barWidth}px, calc(100% - 24px))`
        : '';
      this.bodyEl.style.height = '';
      this.bodyEl.style.maxHeight = '';
      this.bodyEl.style.minHeight = '';
      this.bodyEl.style.overflowY = '';
      return;
    }

    if (isCollapsed) {
      this.containerEl.style.width = sz?.width
        ? `min(${Math.max(320, sz.width)}px, calc(100% - 24px))`
        : '';
      this.bodyEl.style.height = '';
      this.bodyEl.style.maxHeight = '';
      this.bodyEl.style.minHeight = '';
      this.bodyEl.style.overflowY = '';
      return;
    }

    this.containerEl.style.width = sz?.width
      ? `min(${sz.width}px, calc(100% - 20px))`
      : '';

    if (sz?.bodyHeight) {
      if (useFocusStage) {
        this.bodyEl.style.minHeight = `${sz.bodyHeight}px`;
        this.bodyEl.style.maxHeight = `${sz.bodyHeight}px`;
        this.bodyEl.style.height = '';
        this.bodyEl.style.overflowY = 'auto';
      } else {
        this.bodyEl.style.height = hasLines ? `${sz.bodyHeight}px` : '';
        this.bodyEl.style.maxHeight = `${sz.bodyHeight}px`;
        this.bodyEl.style.minHeight = '';
        this.bodyEl.style.overflowY = '';
      }
    } else {
      this.bodyEl.style.height = '';
      this.bodyEl.style.maxHeight = '';
      this.bodyEl.style.minHeight = '';
      this.bodyEl.style.overflowY = '';
    }
    this.syncTrackFocalPadding();
  }

  private async handleCopy(format: ExportFormat): Promise<void> {
    if (this.state.lines.length === 0) return;
    const text = exportTranscript(this.state.track, this.state.lines, format);
    try {
      await navigator.clipboard.writeText(text);
      this.callbacks.onCopySuccess?.('Transcript copied to clipboard');
    } catch {
      this.callbacks.onCopySuccess?.('Unable to access clipboard in this context');
    }
  }

  private handleDownload(format: ExportFormat): void {
    if (this.state.lines.length === 0) return;
    const text = exportTranscript(this.state.track, this.state.lines, format);
    const slug = (this.state.track?.title || 'lyriclens-transcript')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${slug || 'lyriclens'}.${format}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.callbacks.onCopySuccess?.(`Downloaded ${slug || 'lyriclens'}.${format}`);
  }

  update(nextState: OverlayState): void {
    const prevVideoId = this.state.track?.videoId;
    this.state = nextState;
    const {
      prefs,
      mode,
      track,
      lines,
      currentTimeMs,
      interimText,
      liveStatus,
      isLoading,
      loadingLabel,
      error,
      candidates,
    } = nextState;

    // Reset manual search results, practice loop, and close inline edit if user switched songs
    if ((track?.videoId && prevVideoId && track.videoId !== prevVideoId) || mode !== 'lrc' || lines.length === 0) {
      if (this.practiceLoop || this.practicePendingStartIndex !== null) {
        this.practiceLoop = null;
        this.practicePendingStartIndex = null;
        this.loopRepeatCount = 0;
      }
    }
    if (track?.videoId && prevVideoId && track.videoId !== prevVideoId) {
      this.manualCandidates = null;
      this.syncAnchorA = null;
      this.driftUndoSnapshot = null;
      this.dismissedMismatchTrackKey = '';
      this.drawerInputEl.value = nextState.searchQueryHint || '';
      if (this.editModeActive) {
        this.editModeActive = false;
        this.editingLineId = null;
        this.editBtn.dataset.active = 'false';
        this.editBannerEl.classList.add('ll-hidden');
      }
    }

    // Enforce active line/section loop seamlessly on every playback tick
    const loopBounds =
      mode === 'lrc' && lines.length > 0
        ? computeLoopBounds(lines, this.practiceLoop, prefs.offsetMs)
        : null;
    if (
      loopBounds &&
      this.callbacks.onSeekToMs &&
      !this.tapSyncActive &&
      !this.editModeActive &&
      shouldTriggerLoopRewind({
        currentTimeMs,
        bounds: loopBounds,
        nowMs: Date.now(),
        lastSeekAtMs: this.lastLoopSeekAtMs,
      })
    ) {
      this.lastLoopSeekAtMs = Date.now();
      this.loopRepeatCount += 1;
      this.callbacks.onSeekToMs(loopBounds.startMs);
    }

    // Font scale & glass opacity CSS variables
    const fontScale = prefs.fontScale ?? 1;
    const opacity = prefs.opacity ?? 0.92;
    this.containerEl.style.setProperty('--ll-font-scale', String(fontScale));
    this.containerEl.style.setProperty('--ll-bg-alpha', String(opacity));
    this.fontScaleInputEl.value = String(fontScale);
    this.fontScaleValEl.textContent = `${fontScale.toFixed(2)}x`;
    this.opacityInputEl.value = String(opacity);
    this.opacityValEl.textContent = `${Math.round(opacity * 100)}%`;
    this.autoHideCheckboxEl.checked = prefs.autoHideControls !== false;

    const isSubtitleBar = prefs.viewMode === 'subtitle';
    this.containerEl.classList.toggle('ll-subtitle-mode', isSubtitleBar);
    this.barModeBtn.textContent = isSubtitleBar ? 'Full' : 'Subtitle';
    this.barModeBtn.title = isSubtitleBar
      ? 'Return to full scrollable lyrics view (Alt+B)'
      : 'Switch to a compact bottom subtitle bar (Alt+B)';
    this.barModeBtn.dataset.active = String(isSubtitleBar);

    const pronStyle = prefs.pronunciationStyle ?? 'standard';
    const isKaraoke = pronStyle === 'karaoke';
    this.containerEl.classList.toggle('ll-karaoke-mode', isKaraoke);
    this.karaokeBtn.dataset.active = String(isKaraoke);

    const transitionStyle: LyricTransitionStyle = prefs.transitionStyle ?? 'glide';
    const useFocusStage =
      transitionStyle === 'focus' && !this.editModeActive && !this.tapSyncActive;
    this.containerEl.classList.toggle('ll-transition-glide', transitionStyle === 'glide');
    this.containerEl.classList.toggle('ll-transition-focus', useFocusStage);
    this.motionGlideBtn.dataset.active = String(transitionStyle === 'glide');
    this.motionFocusBtn.dataset.active = String(transitionStyle === 'focus');
    this.motionClassicBtn.dataset.active = String(transitionStyle === 'classic');

    const isCalmHighlight = prefs.calmHighlight !== false;
    this.containerEl.classList.toggle('ll-calm-highlight', isCalmHighlight);
    this.toneCalmBtn.dataset.active = String(isCalmHighlight);
    this.toneAmberBtn.dataset.active = String(!isCalmHighlight);

    const motionExplain =
      transitionStyle === 'focus'
        ? 'Focus: 2 fixed lines only (no scrolling)'
        : transitionStyle === 'classic'
          ? 'Classic: larger active font in list view'
          : 'Glide: smooth scrolling without text jumping';
    const toneExplain = isCalmHighlight
      ? 'Calm: low-glare warm highlight'
      : 'Amber: bright amber highlight box';
    this.displayHintEl.textContent = `${motionExplain} · ${toneExplain}`;

    // Position & saved custom dimensions (skip overwriting while live dragging/resizing)
    if (!this.isDragging && !this.isResizing && !isSubtitleBar) {
      this.containerEl.style.transform = `translate3d(${prefs.position.x}px, ${prefs.position.y}px, 0)`;
    }
    if (!this.isResizing) {
      this.applyOverlaySize(
        prefs,
        isSubtitleBar,
        prefs.collapsed && !isSubtitleBar,
        useFocusStage,
        lines.length > 0
      );
    }

    // Header metadata
    const metaParts: string[] = [];
    if (mode === 'live') {
      metaParts.push(
        liveStatus === 'listening'
          ? 'Tab Audio'
          : liveStatus === 'reconnecting'
            ? 'Reconnecting'
            : liveStatus === 'connecting'
              ? 'Connecting Audio'
              : 'Audio Listen'
      );
    } else if (track?.isInstrumental) {
      metaParts.push('Instrumental');
      if (track.provider === 'youtube-ai') metaParts.push('AI Video');
      if (nextState.isSavedFromCache) metaParts.push('Saved');
    } else if (track?.detectedLanguage) {
      metaParts.push(track.detectedLanguage);
      if (track.provider && track.provider !== 'custom') {
        metaParts.push(
          track.provider === 'youtube-ai'
            ? 'AI Video'
            : track.provider === 'kugou'
              ? 'Kugou'
              : track.provider === 'netease'
                ? 'NetEase'
                : 'LRCLIB'
        );
      }
      if (nextState.isSavedFromCache) metaParts.push('Saved');
    }
    this.metaEl.textContent = metaParts.join(' · ');

    // Header & More menu button visibility
    const showMatchTools =
      mode === 'lrc' &&
      Boolean(
        this.callbacks.onSelectCandidate ||
          this.callbacks.onManualSearchLrclib ||
          this.callbacks.onTranscribeYouTubeVideo
      );
    this.matchesBtn.classList.toggle('ll-hidden', !showMatchTools || isSubtitleBar);
    const candCount = (this.manualCandidates ?? candidates ?? []).length;
    this.matchesBtn.textContent =
      candCount > 0 ? `Wrong lyrics? (${candCount})` : 'Wrong lyrics? (Switch)';
    this.matchesBtn.dataset.active = String(this.matchDrawerOpen);

    this.refreshBtn.classList.toggle(
      'll-hidden',
      mode !== 'lrc' || !this.callbacks.onRefreshSong || isSubtitleBar
    );
    const canEdit = mode === 'lrc' && lines.length > 0 && Boolean(this.callbacks.onSaveCustomTimings);
    this.editBtn.classList.toggle('ll-hidden', !canEdit || isSubtitleBar);
    this.editBtn.dataset.active = String(this.editModeActive);
    this.editBtn.textContent = this.editModeActive ? 'Edit lyrics · On' : 'Edit lyrics';
    this.tapSyncBtn.classList.toggle('ll-hidden', !canEdit || isSubtitleBar);
    this.tapSyncBtn.dataset.active = String(this.tapSyncActive);
    this.syncTapBtn.classList.toggle('ll-hidden', !canEdit);
    this.logsBtn.textContent = prefs.showLogs ? 'Diagnostic Logs · On' : 'Diagnostic Logs';
    const isPracticeHighlight =
      Boolean(loopBounds) || Math.abs((nextState.playbackRate ?? 1) - 1) > 0.02;
    this.moreBtn.dataset.hasActive = String(
      Boolean(prefs.showLogs) ||
        this.editModeActive ||
        this.tapSyncActive ||
        this.matchDrawerOpen ||
        this.practicePanelOpen ||
        isPracticeHighlight
    );

    const compactView = prefs.collapsed || isSubtitleBar;

    // Collapse / Subtitle Bar state
    this.containerEl.classList.toggle('ll-collapsed', prefs.collapsed && !isSubtitleBar);
    this.collapseBtn.classList.toggle('ll-hidden', isSubtitleBar);
    this.collapseBtn.textContent = prefs.collapsed ? 'Expand overlay' : 'Collapse overlay';
    this.toolbarEl.classList.toggle('ll-hidden', compactView);
    this.syncPanelEl.classList.toggle(
      'll-hidden',
      compactView || mode !== 'lrc' || !this.syncPanelOpen
    );
    this.displayPanelEl.classList.toggle('ll-hidden', !this.displayPanelOpen || (prefs.collapsed && !isSubtitleBar));
    this.editBannerEl.classList.toggle('ll-hidden', compactView || !this.editModeActive);
    this.drawerEl.classList.toggle('ll-hidden', compactView || !this.matchDrawerOpen);
    this.bodyEl.classList.toggle('ll-hidden', compactView);
    this.footerEl.classList.toggle('ll-hidden', compactView);
    this.collapsedEl.classList.toggle('ll-hidden', !compactView);

    this.renderPracticeControls(loopBounds);
    this.renderLogsDrawer();
    this.updateChromeAutoHide();

    // Toggle active states
    this.origBtn.dataset.active = String(prefs.showOriginal);
    this.pronBtn.dataset.active = String(prefs.showPronunciation);
    this.transBtn.dataset.active = String(prefs.showTranslation);

    // Target language select
    if (this.langSelect.value !== prefs.targetLanguage) {
      this.langSelect.value = prefs.targetLanguage;
    }

    // Compact Sync toggle + tucked Timing Sync offset readout (visible in Synced LRC mode)
    const sec = prefs.offsetMs / 1000;
    const formattedOffset = `${sec > 0 ? '+' : ''}${sec.toFixed(1)}s`;
    const activeTrackKey = track?.cacheKey || track?.videoId || 'current';
    const hasActiveAnchor = Boolean(
      this.syncAnchorA && this.syncAnchorA.trackKey === activeTrackKey
    );
    const hasDriftUndo = Boolean(
      this.driftUndoSnapshot && this.driftUndoSnapshot.trackKey === activeTrackKey
    );
    this.syncToggleBtn.classList.toggle('ll-hidden', mode !== 'lrc');
    this.syncToggleBtn.textContent = prefs.offsetMs !== 0 ? formattedOffset : 'Sync';
    this.syncToggleBtn.dataset.active = String(
      this.syncPanelOpen || prefs.offsetMs !== 0 || hasActiveAnchor
    );
    this.offsetValBtn.textContent = formattedOffset;
    this.syncUndoBtn.classList.toggle('ll-hidden', !hasDriftUndo);
    this.syncHintEl.textContent = hasActiveAnchor && this.syncAnchorA
      ? `Anchor 1 set (Line ${this.syncAnchorA.point.lineIndex + 1}) · click "Fix drift here" on a later line if timing drifts`
      : 'Click "Match now" on the singing line — click a later line too if it drifts';

    // Active line index
    const activeIndex =
      mode === 'lrc'
        ? findActiveLineIndex(lines, currentTimeMs, prefs.offsetMs)
        : lines.length - 1;

    // Collapsed / Subtitle Bar view render
    if (compactView) {
      this.renderCollapsedPreview(lines, activeIndex, interimText);
      this.updateKaraokeProgress(lines, activeIndex, currentTimeMs, prefs.offsetMs, isKaraoke, true);
      return;
    }

    if (this.matchDrawerOpen) {
      this.renderMatchDrawer();
    }

    this.renderFooter();

    // Loading / Error / Empty states
    if (isLoading && lines.length === 0) {
      this.lastLinesSignature = `loading:${loadingLabel ?? ''}`;
      this.bodyEl.textContent = '';
      const skel = document.createElement('div');
      skel.className = 'll-skeleton';
      const label = document.createElement('div');
      label.style.fontSize = '12.5px';
      label.style.color = '#FBBF24';
      label.style.marginBottom = '4px';
      label.textContent = loadingLabel || 'Annotating lyrics with Gemini...';
      skel.appendChild(label);
      for (let i = 0; i < 3; i++) {
        const row = document.createElement('div');
        row.className = 'll-skel-row';
        skel.appendChild(row);
      }
      this.bodyEl.appendChild(skel);
      return;
    }

    if (track?.isInstrumental && lines.length === 0 && !error) {
      const instSig = `instrumental:${track.videoId}:${Boolean(this.callbacks.onTranscribeYouTubeVideo)}`;
      if (this.lastLinesSignature === instSig) return;
      this.lastLinesSignature = instSig;
      this.bodyEl.textContent = '';

      const box = document.createElement('div');
      box.className = 'll-empty';

      const heading = document.createElement('div');
      heading.style.color = '#F8FAFC';
      heading.style.fontWeight = '600';
      heading.style.marginBottom = '4px';
      heading.textContent = 'Instrumental track · No vocals detected';
      box.appendChild(heading);

      const sub = document.createElement('div');
      sub.style.fontSize = '12px';
      sub.style.color = '#94A0B8';
      sub.textContent =
        'No sung lyrics were heard in this video. This result is cached so replays stay quiet.';
      box.appendChild(sub);

      const actions = document.createElement('div');
      actions.className = 'll-empty-actions';

      if (this.callbacks.onTranscribeYouTubeVideo) {
        const retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.className = 'll-btn-secondary';
        retryBtn.textContent = 'Retry AI Transcribe';
        retryBtn.addEventListener('click', () => {
          this.callbacks.onTranscribeYouTubeVideo?.();
        });
        actions.appendChild(retryBtn);
      }

      if (this.callbacks.onManualSearchLrclib || this.callbacks.onSelectCandidate) {
        const searchBtn = document.createElement('button');
        searchBtn.type = 'button';
        searchBtn.className = 'll-btn-secondary';
        searchBtn.textContent = 'Search Manually';
        searchBtn.addEventListener('click', () => {
          this.toggleMatchDrawer(true);
        });
        actions.appendChild(searchBtn);
      }

      if (actions.childElementCount > 0) {
        box.appendChild(actions);
      }
      this.bodyEl.appendChild(box);
      return;
    }

    if ((error || nextState.noNativeMatchReason) && lines.length === 0) {
      const reasonText = nextState.noNativeMatchReason || error || '';
      const errSig = `error:${reasonText}:${Boolean(this.callbacks.onTranscribeYouTubeVideo)}:${Boolean(this.callbacks.onStartLiveMode)}:${candCount}`;
      if (this.lastLinesSignature === errSig) return;
      this.lastLinesSignature = errSig;
      this.bodyEl.textContent = '';

      const box = document.createElement('div');
      box.className = nextState.noNativeMatchReason ? 'll-empty' : 'll-error';
      const msg = document.createElement('div');
      msg.textContent = reasonText;
      box.appendChild(msg);

      const actions = document.createElement('div');
      actions.className = 'll-empty-actions';

      if (this.callbacks.onTranscribeYouTubeVideo) {
        const aiBtn = document.createElement('button');
        aiBtn.type = 'button';
        aiBtn.className = 'll-btn-primary';
        aiBtn.textContent = 'AI Transcribe Video';
        aiBtn.addEventListener('click', () => {
          this.callbacks.onTranscribeYouTubeVideo?.();
        });
        actions.appendChild(aiBtn);
      }

      if (this.callbacks.onStartLiveMode) {
        const liveBtn = document.createElement('button');
        liveBtn.type = 'button';
        liveBtn.className = this.callbacks.onTranscribeYouTubeVideo
          ? 'll-btn-secondary'
          : 'll-btn-primary';
        liveBtn.textContent = 'Start Live Listening';
        liveBtn.addEventListener('click', () => {
          this.callbacks.onStartLiveMode?.();
        });
        actions.appendChild(liveBtn);
      }

      if (this.callbacks.onManualSearchLrclib || this.callbacks.onSelectCandidate) {
        const searchBtn = document.createElement('button');
        searchBtn.type = 'button';
        searchBtn.className = 'll-btn-secondary';
        searchBtn.textContent =
          candCount > 0 ? `Browse Matches (${candCount})` : 'Search LRCLIB Manually';
        searchBtn.addEventListener('click', () => {
          this.toggleMatchDrawer(true);
        });
        actions.appendChild(searchBtn);
      }

      if (actions.childElementCount > 0) {
        box.appendChild(actions);
      }
      this.bodyEl.appendChild(box);
      return;
    }

    if (lines.length === 0 && !interimText) {
      const emptySig = `empty:${nextState.emptyPrompt ?? ''}:${nextState.emptyActionLabel ?? ''}:${Boolean(this.callbacks.onTranscribeYouTubeVideo)}`;
      if (this.lastLinesSignature === emptySig) return;
      this.lastLinesSignature = emptySig;
      this.bodyEl.textContent = '';
      const empty = document.createElement('div');
      empty.className = 'll-empty';
      const msg = document.createElement('div');
      msg.textContent =
        nextState.emptyPrompt ||
        (mode === 'live'
          ? 'Listening for vocals — spoken or sung lyrics will appear here in real time.'
          : 'Select a sample track or search LRCLIB to load synced multilingual lyrics.');
      empty.appendChild(msg);

      const actions = document.createElement('div');
      actions.className = 'll-empty-actions';

      if (nextState.emptyActionLabel && this.callbacks.onLoadCurrentSong) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'll-btn-primary';
        btn.textContent = nextState.emptyActionLabel;
        btn.addEventListener('click', () => {
          this.callbacks.onLoadCurrentSong?.();
        });
        actions.appendChild(btn);
      }

      if (mode === 'lrc' && this.callbacks.onTranscribeYouTubeVideo) {
        const aiBtn = document.createElement('button');
        aiBtn.type = 'button';
        aiBtn.className = nextState.emptyActionLabel ? 'll-btn-secondary' : 'll-btn-primary';
        aiBtn.textContent = 'AI Transcribe Video';
        aiBtn.addEventListener('click', () => {
          this.callbacks.onTranscribeYouTubeVideo?.();
        });
        actions.appendChild(aiBtn);
      }

      if (mode === 'lrc' && this.callbacks.onManualSearchLrclib) {
        const manualBtn = document.createElement('button');
        manualBtn.type = 'button';
        manualBtn.className = 'll-btn-secondary';
        manualBtn.textContent = 'Search Manually';
        manualBtn.addEventListener('click', () => {
          this.toggleMatchDrawer(true);
        });
        actions.appendChild(manualBtn);
      }

      if (actions.childElementCount > 0) {
        empty.appendChild(actions);
      }

      this.bodyEl.appendChild(empty);
      return;
    }

    const mismatchInfo =
      mode === 'lrc'
        ? analyzeTimingMismatch({
            videoDurationSec: nextState.videoDurationSec,
            trackDurationSec: track?.durationSec,
            lines,
            isTimingEstimated: track?.isTimingEstimated,
            offsetMs: prefs.offsetMs,
          })
        : { hasMismatch: false, kind: 'none' as const, deltaSec: 0, message: '' };
    const mismatchSig =
      mismatchInfo.hasMismatch && this.dismissedMismatchTrackKey !== activeTrackKey
        ? `mm:${mismatchInfo.kind}:${mismatchInfo.deltaSec}`
        : 'mm:none';

    // Check if full line list DOM needs rebuild or only active highlight update
    const signature = [
      mode,
      useFocusStage ? `focus:${activeIndex}` : transitionStyle,
      this.tapSyncActive ? `tap:${this.tapSyncCursor}` : 'notap',
      this.editModeActive ? `edit:${this.editingLineId ?? 'none'}` : 'noedit',
      this.syncPanelOpen ? 'syncpanel' : 'nosyncpanel',
      hasActiveAnchor && this.syncAnchorA ? `anchor:${this.syncAnchorA.point.lineIndex}` : 'noanchor',
      mismatchSig,
      loopBounds ? `loop:${loopBounds.startIndex}-${loopBounds.endIndex}` : 'noloop',
      track?.isTimingEstimated ? 'est' : 'synced',
      isLoading ? `busy:${loadingLabel ?? ''}` : 'idle',
      error ? `err:${error}` : 'ok',
      prefs.showOriginal,
      prefs.showPronunciation,
      prefs.showTranslation,
      pronStyle,
      useFocusStage ? interimText : '',
      lines
        .map(
          (l) =>
            `${l.id}:${l.startTimeMs}:${l.original.length}:${l.pronunciation.length}:${l.translation.length}`
        )
        .join('|'),
    ].join('::');

    if (signature !== this.lastLinesSignature) {
      const sameTrack =
        Boolean(this.lastRenderedTrackKey) &&
        this.lastRenderedTrackKey === activeTrackKey &&
        Boolean(this.linesTrackEl);
      this.lastLinesSignature = signature;
      if (useFocusStage) {
        this.cancelSmoothScroll();
        this.linesTrackEl = null;
        this.interimEl = null;
        this.renderFocusStage(
          lines,
          activeIndex,
          interimText,
          isLoading ? loadingLabel : undefined,
          !isLoading && error ? error : undefined
        );
      } else {
        this.renderAllLines(
          lines,
          activeIndex,
          interimText,
          isLoading ? loadingLabel : undefined,
          !isLoading && error ? error : undefined,
          sameTrack
        );
        this.lastRenderedTrackKey = activeTrackKey;
        if (!this.editingLineId) {
          this.scrollToActiveLine(activeIndex, Boolean(interimText), !sameTrack);
        }
      }
      this.lastActiveIndex = activeIndex;
    } else if (!useFocusStage) {
      const interimChanged = this.updateInterimBox(interimText);
      if (activeIndex !== this.lastActiveIndex) {
        this.updateActiveClasses(activeIndex);
        this.lastActiveIndex = activeIndex;
        if (!this.editingLineId) {
          this.scrollToActiveLine(activeIndex, Boolean(interimText), false);
        }
      } else if (interimChanged && Boolean(interimText) && !this.editingLineId) {
        this.scrollToActiveLine(activeIndex, true, false);
      }
    }

    this.updateKaraokeProgress(
      lines,
      activeIndex,
      currentTimeMs,
      prefs.offsetMs,
      isKaraoke,
      false,
      useFocusStage
    );
  }

  private getPronunciationLanguageHint(): string {
    const t = this.state.track;
    return [t?.detectedLanguage ?? '', t?.pronunciationSystem ?? ''].filter(Boolean).join(' ');
  }

  private formatPronunciation(raw: string): string {
    return formatPronunciationForStyle(
      raw,
      this.state.prefs.pronunciationStyle ?? 'standard',
      this.getPronunciationLanguageHint()
    );
  }

  private computeKaraokePct(
    lines: AnnotatedLine[],
    activeIndex: number,
    currentTimeMs: number,
    offsetMs: number
  ): number {
    if (activeIndex < 0 || !lines[activeIndex]) return 100;
    const effectiveMs = currentTimeMs + offsetMs;
    const start = lines[activeIndex].startTimeMs;
    const nextStart = lines[activeIndex + 1]?.startTimeMs;
    const duration =
      typeof nextStart === 'number' && nextStart > start
        ? Math.min(14000, Math.max(900, nextStart - start))
        : 4500;
    const ratio = (effectiveMs - start) / duration;
    return Math.max(0, Math.min(100, Math.round(ratio * 100)));
  }

  private updateKaraokeProgress(
    lines: AnnotatedLine[],
    activeIndex: number,
    currentTimeMs: number,
    offsetMs: number,
    isKaraoke: boolean,
    compactView: boolean,
    useFocusStage = false
  ): void {
    const pct = isKaraoke
      ? this.computeKaraokePct(lines, activeIndex, currentTimeMs, offsetMs)
      : 100;
    if (compactView) {
      this.collapsedEl.style.setProperty('--ll-karaoke-pct', `${pct}%`);
      return;
    }
    const targetEl = useFocusStage
      ? this.bodyEl.querySelector<HTMLDivElement>('.ll-focus-current')
      : this.bodyEl.querySelector<HTMLDivElement>('.ll-line.ll-active');
    if (targetEl) {
      targetEl.style.setProperty('--ll-karaoke-pct', `${pct}%`);
    }
  }

  private renderCollapsedPreview(
    lines: AnnotatedLine[],
    activeIndex: number,
    interimText: string
  ): void {
    const { prefs, mode, track } = this.state;
    const resolvedIdx = activeIndex >= 0 ? activeIndex : 0;
    const line = lines[resolvedIdx];
    const nextLine = !interimText && lines[resolvedIdx + 1] ? lines[resolvedIdx + 1] : null;
    const barSig = [
      interimText,
      resolvedIdx,
      line ? `${line.id}:${line.original}:${line.pronunciation}:${line.translation}` : 'none',
      nextLine ? `${nextLine.id}:${nextLine.original}` : 'nonext',
      prefs.showOriginal,
      prefs.showPronunciation,
      prefs.showTranslation,
      prefs.pronunciationStyle ?? 'standard',
      Boolean(track?.isInstrumental),
    ].join('::');

    if (barSig === this.lastCollapsedSignature) {
      return;
    }
    this.lastCollapsedSignature = barSig;
    this.collapsedEl.textContent = '';

    if (interimText) {
      const currentWrap = document.createElement('div');
      currentWrap.className = 'll-bar-current';
      const txt = document.createElement('div');
      txt.className = 'll-original';
      txt.textContent = interimText;
      currentWrap.appendChild(txt);
      this.collapsedEl.appendChild(currentWrap);
      return;
    }

    if (!line) {
      const idle = document.createElement('div');
      idle.className = 'll-translation';
      idle.textContent = track?.isInstrumental
        ? 'Instrumental track · No vocals'
        : 'Ready for lyrics';
      this.collapsedEl.appendChild(idle);
      return;
    }

    const currentWrap = document.createElement('div');
    currentWrap.className = 'll-bar-current';

    const hasVisibleAnnotated =
      (prefs.showPronunciation && Boolean(line.pronunciation)) ||
      (prefs.showTranslation && Boolean(line.translation));

    let barOrigEl: HTMLDivElement | null = null;
    let barPronEl: HTMLDivElement | null = null;
    let barTransEl: HTMLDivElement | null = null;

    if (prefs.showOriginal || !hasVisibleAnnotated) {
      barOrigEl = document.createElement('div');
      barOrigEl.className = 'll-original';
      barOrigEl.textContent = line.original;
      currentWrap.appendChild(barOrigEl);
    }
    if (prefs.showPronunciation && line.pronunciation) {
      const formattedPron = this.formatPronunciation(line.pronunciation);
      if (formattedPron) {
        barPronEl = document.createElement('div');
        barPronEl.className = 'll-pronunciation';
        barPronEl.textContent = formattedPron;
        currentWrap.appendChild(barPronEl);
      }
    }
    if (prefs.showTranslation && line.translation) {
      barTransEl = document.createElement('div');
      barTransEl.className = 'll-translation';
      barTransEl.textContent = line.translation;
      currentWrap.appendChild(barTransEl);
    }
    const barKaraokeTarget = barPronEl ?? barOrigEl ?? barTransEl;
    if (barKaraokeTarget) {
      barKaraokeTarget.classList.add('ll-karaoke-target');
    }
    this.collapsedEl.appendChild(currentWrap);

    if (nextLine && nextLine.original) {
      const nextRow = document.createElement('div');
      nextRow.className = 'll-bar-next';
      const lbl = document.createElement('span');
      lbl.className = 'll-bar-next-label';
      lbl.textContent = 'Next';
      const previewText = prefs.showOriginal
        ? nextLine.original
        : nextLine.translation || this.formatPronunciation(nextLine.pronunciation) || nextLine.original;
      nextRow.append(lbl, document.createTextNode(previewText));

      if (mode === 'lrc' && this.callbacks.onSeekToMs) {
        nextRow.classList.add('ll-clickable');
        nextRow.title = 'Click to jump to next line';
        nextRow.addEventListener('click', () => {
          const targetPlayerMs = Math.max(0, nextLine.startTimeMs - this.state.prefs.offsetMs);
          this.callbacks.onSeekToMs?.(targetPlayerMs);
        });
      }
      this.collapsedEl.appendChild(nextRow);
    }
  }

  private renderFocusStage(
    lines: AnnotatedLine[],
    activeIndex: number,
    interimText: string,
    busyLabel?: string,
    errorBanner?: string
  ): void {
    const { prefs, mode } = this.state;
    this.bodyEl.textContent = '';

    if (busyLabel) {
      const banner = document.createElement('div');
      banner.className = 'll-notice-banner';
      banner.textContent = busyLabel;
      this.bodyEl.appendChild(banner);
    } else if (errorBanner) {
      const banner = document.createElement('div');
      banner.style.fontSize = '12px';
      banner.style.color = '#FCA5A5';
      banner.style.padding = '7px 10px';
      banner.style.marginBottom = '10px';
      banner.style.borderRadius = '8px';
      banner.style.background = 'rgba(239, 68, 68, 0.12)';
      banner.style.border = '1px solid rgba(239, 68, 68, 0.3)';
      banner.textContent = errorBanner;
      this.bodyEl.appendChild(banner);
    }

    const stage = document.createElement('div');
    stage.className = 'll-focus-stage';

    const resolvedIdx = activeIndex >= 0 ? activeIndex : 0;
    const currentLine = lines[resolvedIdx];
    const nextLine = lines[resolvedIdx + 1];

    // Slot 1: Fixed-position Current Line
    const currentBox = document.createElement('div');
    currentBox.className = 'll-focus-current';

    if (currentLine) {
      const inner = document.createElement('div');
      inner.className = 'll-focus-current-inner';

      const head = document.createElement('div');
      head.className = 'll-line-head';

      const hasVisibleAnnotated =
        (prefs.showPronunciation && Boolean(currentLine.pronunciation)) ||
        (prefs.showTranslation && Boolean(currentLine.translation));

      let focusOrigEl: HTMLDivElement | null = null;
      if (prefs.showOriginal || !hasVisibleAnnotated) {
        focusOrigEl = document.createElement('div');
        focusOrigEl.className = 'll-original';
        if (this.callbacks.onLookupWord) {
          const tokens = this.tokenizeLineForWords(currentLine.original);
          for (const tok of tokens) {
            if (tok.clickable) {
              const span = document.createElement('span');
              span.className = 'll-word-token';
              span.textContent = tok.text;
              span.title = `Click for meaning & pronunciation of "${tok.text}"`;
              span.addEventListener('click', (e) => {
                e.stopPropagation();
                void this.openWordLookup(tok.text, currentLine.original);
              });
              focusOrigEl.appendChild(span);
            } else {
              focusOrigEl.appendChild(document.createTextNode(tok.text));
            }
          }
        } else {
          focusOrigEl.textContent = currentLine.original;
        }
        head.appendChild(focusOrigEl);
      }

      const rightCluster = document.createElement('div');
      rightCluster.className = 'll-line-right';

      const focusLoopBounds =
        mode === 'lrc' ? computeLoopBounds(lines, this.practiceLoop, prefs.offsetMs) : null;
      const focusIdx = activeIndex >= 0 ? activeIndex : 0;

      if (mode === 'lrc' && this.callbacks.onSeekToMs) {
        const isFocusLooped = Boolean(
          focusLoopBounds &&
            focusIdx >= focusLoopBounds.startIndex &&
            focusIdx <= focusLoopBounds.endIndex
        );
        const loopBtn = document.createElement('button');
        loopBtn.type = 'button';
        loopBtn.className = 'll-sync-btn ll-loop-btn';
        loopBtn.dataset.active = String(isFocusLooped);
        loopBtn.textContent = isFocusLooped ? '↻ On' : '↻ Loop';
        loopBtn.title = isFocusLooped
          ? 'Stop looping (Alt+P)'
          : 'Loop this line for practice (Alt+P)';
        loopBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.toggleLineLoop(focusIdx);
        });
        rightCluster.appendChild(loopBtn);
      }

      const focusTrackKey = this.state.track?.cacheKey || this.state.track?.videoId || 'current';
      const focusAnchor =
        this.syncAnchorA && this.syncAnchorA.trackKey === focusTrackKey
          ? this.syncAnchorA.point
          : null;
      if (
        mode === 'lrc' &&
        (this.syncPanelOpen || this.state.track?.isTimingEstimated || Boolean(focusAnchor))
      ) {
        const canFixDriftHere = Boolean(
          focusAnchor &&
            this.callbacks.onSaveCustomTimings &&
            Math.abs(currentLine.startTimeMs - focusAnchor.lineStartMs) >= 15_000
        );
        const syncBtn = document.createElement('button');
        syncBtn.type = 'button';
        syncBtn.className = 'll-sync-btn';
        syncBtn.textContent = canFixDriftHere ? 'Fix drift here' : 'Match now';
        syncBtn.title = canFixDriftHere
          ? 'Auto-fix speed drift between Anchor 1 and this line'
          : 'Align this lyric line to the current playback time (click a later line too to fix drift)';
        syncBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.handleSmartSyncLine(focusIdx, currentLine);
        });
        rightCluster.appendChild(syncBtn);
      }

      const ts = document.createElement('span');
      ts.className = 'll-time-seek';
      ts.textContent = formatTimestamp(currentLine.startTimeMs);
      rightCluster.appendChild(ts);

      head.appendChild(rightCluster);
      inner.appendChild(head);

      let focusPronEl: HTMLDivElement | null = null;
      if (prefs.showPronunciation && currentLine.pronunciation) {
        const formattedPron = this.formatPronunciation(currentLine.pronunciation);
        if (formattedPron) {
          focusPronEl = document.createElement('div');
          focusPronEl.className = 'll-pronunciation';
          focusPronEl.textContent = formattedPron;
          inner.appendChild(focusPronEl);
        }
      }

      let focusTransEl: HTMLDivElement | null = null;
      if (prefs.showTranslation && currentLine.translation) {
        focusTransEl = document.createElement('div');
        focusTransEl.className = 'll-translation';
        focusTransEl.textContent = currentLine.translation;
        inner.appendChild(focusTransEl);
      }

      const focusKaraokeTarget = focusPronEl ?? focusOrigEl ?? focusTransEl;
      if (focusKaraokeTarget) {
        focusKaraokeTarget.classList.add('ll-karaoke-target');
      }

      currentBox.appendChild(inner);
    }

    const divider = document.createElement('div');
    divider.className = 'll-focus-divider';

    // Slot 2: Calm Up Next Preview (or live interim caption)
    const nextBox = document.createElement('div');
    nextBox.className = 'll-focus-next';
    const nextInner = document.createElement('div');
    nextInner.className = 'll-focus-next-inner';

    if (interimText) {
      const tagRow = document.createElement('div');
      tagRow.className = 'll-focus-tag-row';
      const tag = document.createElement('span');
      tag.className = 'll-focus-tag';
      tag.textContent = 'Listening · Live';
      tagRow.appendChild(tag);
      const txt = document.createElement('div');
      txt.className = 'll-original';
      txt.textContent = interimText;
      nextInner.append(tagRow, txt);
    } else if (nextLine) {
      const tagRow = document.createElement('div');
      tagRow.className = 'll-focus-tag-row';
      const tag = document.createElement('span');
      tag.className = 'll-focus-tag';
      tag.textContent = 'Up Next';
      const ts = document.createElement('span');
      ts.className = 'll-time-seek';
      ts.textContent = formatTimestamp(nextLine.startTimeMs);
      tagRow.append(tag, ts);
      nextInner.appendChild(tagRow);

      const hasNextAnnotated =
        (prefs.showPronunciation && Boolean(nextLine.pronunciation)) ||
        (prefs.showTranslation && Boolean(nextLine.translation));

      if (prefs.showOriginal || !hasNextAnnotated) {
        const orig = document.createElement('div');
        orig.className = 'll-original';
        orig.textContent = nextLine.original;
        nextInner.appendChild(orig);
      }
      if (prefs.showPronunciation && nextLine.pronunciation) {
        const formattedPron = this.formatPronunciation(nextLine.pronunciation);
        if (formattedPron) {
          const pron = document.createElement('div');
          pron.className = 'll-pronunciation';
          pron.textContent = formattedPron;
          nextInner.appendChild(pron);
        }
      }
      if (prefs.showTranslation && nextLine.translation) {
        const trans = document.createElement('div');
        trans.className = 'll-translation';
        trans.textContent = nextLine.translation;
        nextInner.appendChild(trans);
      }

      if (mode === 'lrc' && this.callbacks.onSeekToMs) {
        nextBox.classList.add('ll-clickable');
        nextBox.title = 'Click to jump to next line';
        nextBox.addEventListener('click', () => {
          const targetPlayerMs = Math.max(0, nextLine.startTimeMs - this.state.prefs.offsetMs);
          this.callbacks.onSeekToMs?.(targetPlayerMs);
        });
      }
    } else {
      const tag = document.createElement('span');
      tag.className = 'll-focus-tag';
      tag.textContent = 'End of lyrics';
      nextInner.appendChild(tag);
    }

    nextBox.appendChild(nextInner);
    stage.append(currentBox, divider, nextBox);
    this.bodyEl.appendChild(stage);
  }

  private renderAllLines(
    lines: AnnotatedLine[],
    activeIndex: number,
    interimText: string,
    busyLabel?: string,
    errorBanner?: string,
    preserveScroll = false
  ): void {
    const { prefs, mode, track } = this.state;
    const prevScrollTop = preserveScroll ? this.bodyEl.scrollTop : 0;
    if (!preserveScroll) {
      this.cancelSmoothScroll();
    } else if (this.linesTrackEl) {
      this.linesTrackEl.style.transform = '';
    }
    this.bodyEl.textContent = '';
    this.linesTrackEl = null;
    this.interimEl = null;

    if (busyLabel) {
      const banner = document.createElement('div');
      banner.className = 'll-notice-banner';
      banner.textContent = busyLabel;
      this.bodyEl.appendChild(banner);
    } else if (errorBanner) {
      const banner = document.createElement('div');
      banner.style.fontSize = '12px';
      banner.style.color = '#FCA5A5';
      banner.style.padding = '7px 10px';
      banner.style.marginBottom = '10px';
      banner.style.borderRadius = '8px';
      banner.style.background = 'rgba(239, 68, 68, 0.12)';
      banner.style.border = '1px solid rgba(239, 68, 68, 0.3)';
      banner.style.lineHeight = '1.45';
      banner.textContent = errorBanner;
      this.bodyEl.appendChild(banner);
    } else if (mode === 'lrc' && track?.isTimingEstimated) {
      const est = document.createElement('div');
      est.className = 'll-notice-banner';
      est.style.display = 'flex';
      est.style.alignItems = 'center';
      est.style.justifyContent = 'space-between';
      est.style.gap = '10px';

      const estText = document.createElement('span');
      estText.textContent =
        'Untimed lyrics · Click "Match now" on the line playing to align timing, or use Live Listening.';
      est.appendChild(estText);

      if (this.callbacks.onStartLiveMode) {
        const liveBtn = document.createElement('button');
        liveBtn.type = 'button';
        liveBtn.className = 'll-btn-primary';
        liveBtn.style.height = '26px';
        liveBtn.style.fontSize = '11px';
        liveBtn.style.padding = '0 9px';
        liveBtn.textContent = 'Live Listen';
        liveBtn.addEventListener('click', () => {
          this.callbacks.onStartLiveMode?.();
        });
        est.appendChild(liveBtn);
      }

      this.bodyEl.appendChild(est);
    } else if (mode === 'lrc') {
      const activeTrackKey = track?.cacheKey || track?.videoId || 'current';
      const mismatch = analyzeTimingMismatch({
        videoDurationSec: this.state.videoDurationSec,
        trackDurationSec: track?.durationSec,
        lines,
        isTimingEstimated: track?.isTimingEstimated,
        offsetMs: prefs.offsetMs,
      });
      if (mismatch.hasMismatch && this.dismissedMismatchTrackKey !== activeTrackKey) {
        const nudge = document.createElement('div');
        nudge.className = 'll-notice-banner';
        nudge.style.display = 'flex';
        nudge.style.alignItems = 'center';
        nudge.style.justifyContent = 'space-between';
        nudge.style.gap = '8px';

        const nudgeText = document.createElement('span');
        nudgeText.textContent = mismatch.message;
        nudge.appendChild(nudgeText);

        const nudgeActions = document.createElement('div');
        nudgeActions.style.display = 'flex';
        nudgeActions.style.alignItems = 'center';
        nudgeActions.style.gap = '5px';
        nudgeActions.style.flexShrink = '0';

        const openSyncBtn = document.createElement('button');
        openSyncBtn.type = 'button';
        openSyncBtn.className = 'll-btn-primary';
        openSyncBtn.style.height = '24px';
        openSyncBtn.style.fontSize = '10.5px';
        openSyncBtn.style.padding = '0 8px';
        openSyncBtn.textContent = 'Sync';
        openSyncBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.syncPanelOpen = true;
          this.lastLinesSignature = '';
          this.update(this.state);
        });
        nudgeActions.appendChild(openSyncBtn);

        if (this.callbacks.onSelectCandidate || this.callbacks.onManualSearchLrclib) {
          const switchBtn = document.createElement('button');
          switchBtn.type = 'button';
          switchBtn.className = 'll-btn-secondary';
          switchBtn.style.height = '24px';
          switchBtn.style.fontSize = '10.5px';
          switchBtn.style.padding = '0 8px';
          switchBtn.textContent = 'Switch Match';
          switchBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.toggleMatchDrawer(true);
          });
          nudgeActions.appendChild(switchBtn);
        }

        const dismissBtn = document.createElement('button');
        dismissBtn.type = 'button';
        dismissBtn.className = 'll-icon-btn';
        dismissBtn.style.height = '24px';
        dismissBtn.style.padding = '0 6px';
        dismissBtn.textContent = '×';
        dismissBtn.title = 'Dismiss timing notice for this song';
        dismissBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.dismissedMismatchTrackKey = activeTrackKey;
          this.lastLinesSignature = '';
          this.update(this.state);
        });
        nudgeActions.appendChild(dismissBtn);

        nudge.appendChild(nudgeActions);
        this.bodyEl.appendChild(nudge);
      }
    }

    const activeLoopBounds =
      mode === 'lrc' ? computeLoopBounds(lines, this.practiceLoop, prefs.offsetMs) : null;

    const trackEl = document.createElement('div');
    trackEl.className = 'll-lines-track';
    this.linesTrackEl = trackEl;
    this.bodyEl.appendChild(trackEl);
    this.syncTrackFocalPadding();

    lines.forEach((line, idx) => {
      const row = document.createElement('div');
      row.className = 'll-line';
      row.dataset.index = String(idx);

      const isInLoop = Boolean(
        activeLoopBounds && idx >= activeLoopBounds.startIndex && idx <= activeLoopBounds.endIndex
      );
      if (isInLoop && !this.tapSyncActive && !this.editModeActive) {
        row.classList.add('ll-in-loop');
      }

      const isEditingThisRow = this.editModeActive && this.editingLineId === line.id;

      if (isEditingThisRow) {
        row.classList.add('ll-editing');
        const editor = this.buildInlineLineEditor(line, idx);
        row.appendChild(editor);
        trackEl.appendChild(row);
        return;
      }

      if (this.tapSyncActive) {
        row.classList.add('ll-clickable');
        if (idx === this.tapSyncCursor) {
          row.classList.add('ll-tap-cursor');
        }
        row.addEventListener('click', () => {
          this.tapSyncCursor = idx;
          this.updateTapSyncBanner();
          this.lastLinesSignature = '';
          this.update(this.state);
        });
      } else if (this.editModeActive) {
        row.classList.add('ll-clickable');
        row.title = 'Click to edit this lyric line & timestamp';
        row.addEventListener('click', () => {
          this.editingLineId = line.id;
          this.lastLinesSignature = '';
          this.update(this.state);
        });
      } else if (mode === 'lrc' && this.callbacks.onSeekToMs) {
        row.classList.add('ll-clickable');
        row.title = `Click row to seek · Click any word for meaning`;
        row.addEventListener('click', () => {
          this.userManualScrollUntil = 0;
          const targetPlayerMs = Math.max(0, line.startTimeMs - this.state.prefs.offsetMs);
          this.callbacks.onSeekToMs?.(targetPlayerMs);
        });
      }

      if (!this.tapSyncActive) {
        if (idx === activeIndex) {
          row.classList.add('ll-active');
        } else if (Math.abs(idx - activeIndex) === 1) {
          row.classList.add('ll-near');
        }
      }

      const head = document.createElement('div');
      head.className = 'll-line-head';

      const hasVisibleAnnotated =
        (prefs.showPronunciation && Boolean(line.pronunciation)) ||
        (prefs.showTranslation && Boolean(line.translation));

      let rowOrigEl: HTMLDivElement | null = null;
      if (prefs.showOriginal || !hasVisibleAnnotated) {
        rowOrigEl = document.createElement('div');
        rowOrigEl.className = 'll-original';
        if (!prefs.showOriginal && !hasVisibleAnnotated) {
          rowOrigEl.style.opacity = '0.65';
        }
        if (!this.tapSyncActive && !this.editModeActive && this.callbacks.onLookupWord) {
          const tokens = this.tokenizeLineForWords(line.original);
          for (const tok of tokens) {
            if (tok.clickable) {
              const span = document.createElement('span');
              span.className = 'll-word-token';
              span.textContent = tok.text;
              span.title = `Click for meaning & pronunciation of "${tok.text}"`;
              span.addEventListener('click', (e) => {
                e.stopPropagation();
                void this.openWordLookup(tok.text, line.original);
              });
              rowOrigEl.appendChild(span);
            } else {
              rowOrigEl.appendChild(document.createTextNode(tok.text));
            }
          }
        } else {
          rowOrigEl.textContent = line.original;
        }
        head.appendChild(rowOrigEl);
      }

      const rightCluster = document.createElement('div');
      rightCluster.className = 'll-line-right';

      if (mode === 'lrc' && !this.tapSyncActive) {
        if (!this.editModeActive && this.callbacks.onSeekToMs) {
          const loopBtn = document.createElement('button');
          loopBtn.type = 'button';
          loopBtn.className = 'll-sync-btn ll-loop-btn';
          loopBtn.dataset.active = String(isInLoop);
          loopBtn.textContent = isInLoop ? '↻ On' : '↻ Loop';
          loopBtn.title = isInLoop
            ? 'Stop looping this line or section (Alt+P)'
            : 'Repeat this line for practice (hover another line and click Loop to here for a chorus)';
          loopBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.toggleLineLoop(idx);
          });
          rightCluster.appendChild(loopBtn);

          if (
            activeLoopBounds &&
            idx !== activeLoopBounds.startIndex &&
            !(idx === activeLoopBounds.endIndex && activeLoopBounds.endIndex > activeLoopBounds.startIndex)
          ) {
            const toBBtn = document.createElement('button');
            toBBtn.type = 'button';
            toBBtn.className = 'll-sync-btn';
            toBBtn.textContent = 'Loop to here';
            toBBtn.title = `Repeat section from line ${activeLoopBounds.startIndex + 1} through line ${idx + 1}`;
            toBBtn.addEventListener('click', (e) => {
              e.stopPropagation();
              this.extendLoopToLine(idx);
            });
            rightCluster.appendChild(toBBtn);
          }
        }

        if (this.editModeActive && this.callbacks.onSaveCustomTimings) {
          const editRowBtn = document.createElement('button');
          editRowBtn.type = 'button';
          editRowBtn.className = 'll-sync-btn';
          editRowBtn.textContent = 'Edit';
          editRowBtn.title = 'Fix this line text, pronunciation, translation, or timestamp';
          editRowBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.toggleEditMode(true, line.id);
          });
          rightCluster.appendChild(editRowBtn);
        }

        const rowTrackKey = track?.cacheKey || track?.videoId || 'current';
        const rowAnchor =
          this.syncAnchorA && this.syncAnchorA.trackKey === rowTrackKey
            ? this.syncAnchorA.point
            : null;
        if (
          !this.editModeActive &&
          (this.syncPanelOpen || track?.isTimingEstimated || Boolean(rowAnchor))
        ) {
          const canFixDriftHere = Boolean(
            rowAnchor &&
              this.callbacks.onSaveCustomTimings &&
              Math.abs(line.startTimeMs - rowAnchor.lineStartMs) >= 15_000
          );
          const syncBtn = document.createElement('button');
          syncBtn.type = 'button';
          syncBtn.className = 'll-sync-btn';
          syncBtn.textContent = canFixDriftHere ? 'Fix drift here' : 'Match now';
          syncBtn.title = canFixDriftHere
            ? 'Auto-fix speed drift between Anchor 1 and this line'
            : 'Align this lyric line to the current playback time (click a later line too to fix drift)';
          syncBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.handleSmartSyncLine(idx, line);
          });
          rightCluster.appendChild(syncBtn);
        }
      }

      const ts = document.createElement('span');
      ts.className = 'll-time-seek';
      const shownMs = this.tapSyncActive
        ? (this.tapDraftTimestamps[idx] ?? line.startTimeMs)
        : line.startTimeMs;
      ts.textContent = formatTimestamp(shownMs);
      rightCluster.appendChild(ts);

      head.appendChild(rightCluster);
      row.appendChild(head);

      let rowPronEl: HTMLDivElement | null = null;
      if (prefs.showPronunciation && line.pronunciation) {
        const formattedPron = this.formatPronunciation(line.pronunciation);
        if (formattedPron) {
          rowPronEl = document.createElement('div');
          rowPronEl.className = 'll-pronunciation';
          rowPronEl.textContent = formattedPron;
          row.appendChild(rowPronEl);
        }
      }

      let rowTransEl: HTMLDivElement | null = null;
      if (prefs.showTranslation && line.translation) {
        rowTransEl = document.createElement('div');
        rowTransEl.className = 'll-translation';
        rowTransEl.textContent = line.translation;
        row.appendChild(rowTransEl);
      }

      const rowKaraokeTarget = rowPronEl ?? rowOrigEl ?? rowTransEl;
      if (rowKaraokeTarget) {
        rowKaraokeTarget.classList.add('ll-karaoke-target');
      }

      trackEl.appendChild(row);
    });

    this.updateInterimBox(interimText);

    if (preserveScroll) {
      this.bodyEl.scrollTop = prevScrollTop;
      if (this.scrollRafId === null) {
        this.scrollCurrentTop = this.bodyEl.scrollTop;
      }
    }
  }

  private updateInterimBox(interimText: string): boolean {
    const parent = this.linesTrackEl ?? this.bodyEl;
    if (!interimText) {
      if (this.interimEl) {
        this.interimEl.remove();
        this.interimEl = null;
        return true;
      }
      return false;
    }

    if (!this.interimEl) {
      const interimBox = document.createElement('div');
      interimBox.className = 'll-interim';
      const label = document.createElement('div');
      label.className = 'll-interim-label';
      label.textContent = 'Listening · Interim caption';
      const text = document.createElement('div');
      text.className = 'll-interim-text';
      text.textContent = interimText;
      interimBox.append(label, text);
      parent.appendChild(interimBox);
      this.interimEl = interimBox;
      return true;
    }

    const textEl = this.interimEl.querySelector<HTMLDivElement>('.ll-interim-text');
    if (textEl && textEl.textContent !== interimText) {
      textEl.textContent = interimText;
      return true;
    }
    return false;
  }

  private buildInlineLineEditor(line: AnnotatedLine, idx: number): HTMLDivElement {
    const wrap = document.createElement('div');
    wrap.className = 'll-line-editor';
    const stopKeys = (e: Event) => e.stopPropagation();
    wrap.addEventListener('click', stopKeys);
    wrap.addEventListener('keydown', stopKeys);
    wrap.addEventListener('keyup', stopKeys);
    wrap.addEventListener('keypress', stopKeys);

    let draftMs = line.startTimeMs;

    // Row 1: Timestamp + nudge + Set Now
    const timeRow = document.createElement('div');
    timeRow.className = 'll-ed-row';
    const timeLbl = document.createElement('span');
    timeLbl.className = 'll-ed-label';
    timeLbl.textContent = 'Time';
    const timeInput = document.createElement('input');
    timeInput.type = 'text';
    timeInput.className = 'll-ed-input ll-ed-input-time';
    timeInput.value = formatTimestamp(draftMs, true);
    timeInput.placeholder = 'mm:ss.cc';

    const syncDraftTime = (nextMs: number) => {
      draftMs = Math.max(0, Math.round(nextMs));
      timeInput.value = formatTimestamp(draftMs, true);
    };

    const minusBtn = document.createElement('button');
    minusBtn.type = 'button';
    minusBtn.className = 'll-ed-mini-btn';
    minusBtn.textContent = '-0.2s';
    minusBtn.addEventListener('click', () => {
      syncDraftTime(this.parseTimestampInput(timeInput.value, draftMs) - 200);
    });

    const plusBtn = document.createElement('button');
    plusBtn.type = 'button';
    plusBtn.className = 'll-ed-mini-btn';
    plusBtn.textContent = '+0.2s';
    plusBtn.addEventListener('click', () => {
      syncDraftTime(this.parseTimestampInput(timeInput.value, draftMs) + 200);
    });

    const nowBtn = document.createElement('button');
    nowBtn.type = 'button';
    nowBtn.className = 'll-ed-mini-btn';
    nowBtn.textContent = 'Set Now';
    nowBtn.title = 'Stamp exact current playback time';
    nowBtn.addEventListener('click', () => {
      syncDraftTime(this.state.currentTimeMs + this.state.prefs.offsetMs);
    });

    const shiftBelowBtn = document.createElement('button');
    shiftBelowBtn.type = 'button';
    shiftBelowBtn.className = 'll-ed-mini-btn';
    shiftBelowBtn.textContent = 'Shift ↓';
    shiftBelowBtn.title =
      'Apply this timestamp change to this line AND every subsequent line (fixes mid-song pauses or intros)';
    shiftBelowBtn.addEventListener('click', () => {
      const nextTimeMs = this.parseTimestampInput(timeInput.value, draftMs);
      const deltaMs = nextTimeMs - line.startTimeMs;
      if (deltaMs === 0) {
        this.showSyncFeedback('Change time or click Set Now first, then click Shift ↓');
        return;
      }
      const nextOrig = origInput.value.trim();
      const nextPron = pronInput.value.trim();
      const nextTrans = transInput.value.trim();
      let shiftedCount = 0;
      const updated = this.state.lines.map((l, i) => {
        if (i < idx) return l;
        shiftedCount += 1;
        if (l.id === line.id) {
          return {
            ...l,
            startTimeMs: Math.max(0, nextTimeMs),
            original: nextOrig || l.original,
            pronunciation: nextPron,
            translation: nextTrans,
          };
        }
        return {
          ...l,
          startTimeMs: Math.max(0, l.startTimeMs + deltaMs),
        };
      });
      this.editingLineId = null;
      const sec = deltaMs / 1000;
      const deltaLabel = `${sec > 0 ? '+' : ''}${sec.toFixed(1)}s`;
      this.commitEditedLines(updated, `Shifted ${shiftedCount} line(s) by ${deltaLabel}`);
    });

    timeRow.append(timeLbl, timeInput, minusBtn, plusBtn, nowBtn, shiftBelowBtn);

    // Row 2: Original text + Auto-Pron + AI Fix
    const origRow = document.createElement('div');
    origRow.className = 'll-ed-row';
    const origLbl = document.createElement('span');
    origLbl.className = 'll-ed-label';
    origLbl.textContent = 'Orig';
    const origInput = document.createElement('input');
    origInput.type = 'text';
    origInput.className = 'll-ed-input';
    origInput.value = line.original;
    origInput.placeholder = 'Original lyric text...';

    const autoPronBtn = document.createElement('button');
    autoPronBtn.type = 'button';
    autoPronBtn.className = 'll-ed-mini-btn';
    autoPronBtn.textContent = 'Auto-Pron';
    autoPronBtn.title = 'Generate local Mandarin Pinyin, Korean Romanization, or Japanese Kana Romaji';

    origRow.append(origLbl, origInput, autoPronBtn);

    let aiFixBtn: HTMLButtonElement | null = null;
    if (this.callbacks.onAnnotateLine) {
      aiFixBtn = document.createElement('button');
      aiFixBtn.type = 'button';
      aiFixBtn.className = 'll-ed-mini-btn';
      aiFixBtn.textContent = 'AI Fix';
      aiFixBtn.title = 'Re-translate and romanize this line with Gemini';
      origRow.appendChild(aiFixBtn);
    }

    // Row 3: Pronunciation
    const pronRow = document.createElement('div');
    pronRow.className = 'll-ed-row';
    const pronLbl = document.createElement('span');
    pronLbl.className = 'll-ed-label';
    pronLbl.textContent = 'Pron';
    const pronInput = document.createElement('input');
    pronInput.type = 'text';
    pronInput.className = 'll-ed-input';
    pronInput.value = line.pronunciation;
    pronInput.placeholder = 'Latin pronunciation (leave blank for English/Vietnamese)...';
    pronRow.append(pronLbl, pronInput);

    autoPronBtn.addEventListener('click', () => {
      const generated = this.computeAutoPronunciation(origInput.value);
      if (generated) {
        pronInput.value = generated;
      } else {
        this.showSyncFeedback('Auto-Pron applies to Mandarin, Korean, or Japanese Kana text');
      }
    });

    // Row 4: Translation
    const transRow = document.createElement('div');
    transRow.className = 'll-ed-row';
    const transLbl = document.createElement('span');
    transLbl.className = 'll-ed-label';
    transLbl.textContent = 'Trans';
    const transInput = document.createElement('input');
    transInput.type = 'text';
    transInput.className = 'll-ed-input';
    transInput.value = line.translation;
    transInput.placeholder = 'Translation...';
    transRow.append(transLbl, transInput);

    if (aiFixBtn && this.callbacks.onAnnotateLine) {
      const btnRef = aiFixBtn;
      const annotateCb = this.callbacks.onAnnotateLine;
      btnRef.addEventListener('click', async () => {
        const text = origInput.value.trim();
        if (!text) {
          this.showSyncFeedback('Type the original lyric text first');
          return;
        }
        const prevLines = this.state.lines
          .slice(Math.max(0, idx - 2), idx)
          .map((l) => l.original)
          .filter(Boolean);
        btnRef.disabled = true;
        btnRef.textContent = 'AI...';
        try {
          const res = await annotateCb({ line: text, previousLines: prevLines });
          pronInput.value = res.pronunciation ?? '';
          transInput.value = res.translation ?? '';
          this.showSyncFeedback('AI updated pronunciation & translation — click Save');
        } catch (err) {
          this.showSyncFeedback(err instanceof Error ? err.message : 'AI line fix failed');
        } finally {
          btnRef.disabled = false;
          btnRef.textContent = 'AI Fix';
        }
      });
    }

    const saveThisRow = () => {
      const nextTimeMs = this.parseTimestampInput(timeInput.value, draftMs);
      const nextOrig = origInput.value.trim();
      const nextPron = pronInput.value.trim();
      const nextTrans = transInput.value.trim();

      if (!nextOrig && !nextPron && !nextTrans) {
        // Delete blank row instead of storing an empty placeholder
        const filtered = this.state.lines.filter((l) => l.id !== line.id);
        this.editingLineId = null;
        this.commitEditedLines(filtered, 'Removed empty line');
        return;
      }

      const updated = this.state.lines.map((l) =>
        l.id === line.id
          ? {
              ...l,
              startTimeMs: nextTimeMs,
              original: nextOrig,
              pronunciation: nextPron,
              translation: nextTrans,
            }
          : l
      );
      this.editingLineId = null;
      this.commitEditedLines(updated, `Saved line at ${formatTimestamp(nextTimeMs)}`);
    };

    const handleKey = (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        this.editingLineId = null;
        this.lastLinesSignature = '';
        this.update(this.state);
      } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || e.target === timeInput)) {
        e.preventDefault();
        saveThisRow();
      }
    };
    [timeInput, origInput, pronInput, transInput].forEach((inp) => {
      inp.addEventListener('keydown', handleKey);
    });

    // Row 5: Actions
    const actionsRow = document.createElement('div');
    actionsRow.className = 'll-ed-actions';

    const leftActs = document.createElement('div');
    leftActs.className = 'll-ed-actions-left';

    const addBelowBtn = document.createElement('button');
    addBelowBtn.type = 'button';
    addBelowBtn.className = 'll-ed-mini-btn';
    addBelowBtn.textContent = '+ Below';
    addBelowBtn.title = 'Insert a new lyric line right after this one';
    addBelowBtn.addEventListener('click', () => {
      this.insertLineBelow(idx);
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'll-btn-danger-sm';
    delBtn.textContent = 'Delete';
    delBtn.addEventListener('click', () => {
      const filtered = this.state.lines.filter((l) => l.id !== line.id);
      this.editingLineId = null;
      this.commitEditedLines(filtered, 'Deleted lyric line');
    });

    leftActs.append(addBelowBtn, delBtn);

    const rightActs = document.createElement('div');
    rightActs.className = 'll-ed-actions-right';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'll-ed-mini-btn';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', () => {
      this.editingLineId = null;
      this.lastLinesSignature = '';
      this.update(this.state);
    });

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'll-btn-primary';
    saveBtn.style.height = '26px';
    saveBtn.style.padding = '0 11px';
    saveBtn.style.fontSize = '11px';
    saveBtn.textContent = 'Save';
    saveBtn.addEventListener('click', saveThisRow);

    rightActs.append(cancelBtn, saveBtn);
    actionsRow.append(leftActs, rightActs);

    wrap.append(timeRow, origRow, pronRow, transRow, actionsRow);
    window.setTimeout(() => origInput.focus(), 15);
    return wrap;
  }

  private updateActiveClasses(activeIndex: number): void {
    const rows = this.bodyEl.querySelectorAll<HTMLDivElement>('.ll-line');
    rows.forEach((row, idx) => {
      row.classList.toggle('ll-active', idx === activeIndex);
      row.classList.toggle('ll-near', idx !== activeIndex && Math.abs(idx - activeIndex) === 1);
    });
  }

  private syncTrackFocalPadding(): void {
    if (!this.linesTrackEl) return;
    const h = this.bodyEl.clientHeight || 276;
    const padTop = Math.max(44, Math.round(h * 0.32));
    const padBottom = Math.max(96, Math.round(h * 0.54));
    this.linesTrackEl.style.setProperty('--ll-track-pad-top', `${padTop}px`);
    this.linesTrackEl.style.setProperty('--ll-track-pad-bottom', `${padBottom}px`);
  }

  private cancelSmoothScroll(): void {
    if (this.scrollRafId !== null) {
      window.cancelAnimationFrame(this.scrollRafId);
      this.scrollRafId = null;
    }
    this.scrollVelocity = 0;
    this.scrollLastFrameTs = 0;
    if (this.linesTrackEl) {
      this.linesTrackEl.style.transform = '';
    }
    this.scrollCurrentTop = this.bodyEl.scrollTop;
  }

  private animateBodyScrollTo(targetTop: number, immediate = false): void {
    const maxScroll = Math.max(0, this.bodyEl.scrollHeight - this.bodyEl.clientHeight);
    const clampedTarget = Math.max(0, Math.min(maxScroll, targetTop));

    if (immediate) {
      this.cancelSmoothScroll();
      this.bodyEl.scrollTop = Math.round(clampedTarget);
      this.scrollCurrentTop = this.bodyEl.scrollTop;
      this.scrollTargetTop = this.scrollCurrentTop;
      return;
    }

    if (this.scrollRafId === null) {
      this.scrollCurrentTop = this.bodyEl.scrollTop;
      this.scrollVelocity = 0;
      this.scrollLastFrameTs = 0;
    }

    this.scrollTargetTop = clampedTarget;
    this.scrollOmega = chooseLyricScrollOmega(clampedTarget - this.scrollCurrentTop);

    if (
      Math.abs(this.scrollTargetTop - this.scrollCurrentTop) < 0.5 &&
      Math.abs(this.scrollVelocity) < 1.5
    ) {
      this.cancelSmoothScroll();
      this.bodyEl.scrollTop = Math.round(clampedTarget);
      this.scrollCurrentTop = this.bodyEl.scrollTop;
      return;
    }

    if (this.scrollRafId !== null) {
      // Keep the active spring running seamlessly with preserved momentum toward the new target
      return;
    }

    const step = (now: number) => {
      if (this.scrollLastFrameTs === 0) {
        this.scrollLastFrameTs = now;
        this.scrollRafId = window.requestAnimationFrame(step);
        return;
      }

      const dtSec = (now - this.scrollLastFrameTs) / 1000;
      this.scrollLastFrameTs = now;

      const liveMax = Math.max(0, this.bodyEl.scrollHeight - this.bodyEl.clientHeight);
      const next = stepCriticallyDampedSpring({
        position: this.scrollCurrentTop,
        velocity: this.scrollVelocity,
        target: this.scrollTargetTop,
        dtSec,
        omega: this.scrollOmega,
        minPos: 0,
        maxPos: liveMax,
      });

      this.scrollCurrentTop = next.position;
      this.scrollVelocity = next.velocity;

      if (next.settled) {
        this.scrollRafId = null;
        this.scrollLastFrameTs = 0;
        this.bodyEl.scrollTop = Math.round(next.position);
        if (this.linesTrackEl) {
          this.linesTrackEl.style.transform = '';
        }
        return;
      }

      const intTop = Math.floor(next.position);
      const subPx = next.position - intTop;
      this.bodyEl.scrollTop = intTop;
      if (this.linesTrackEl) {
        this.linesTrackEl.style.transform =
          subPx > 0.001 ? `translate3d(0, ${(-subPx).toFixed(3)}px, 0)` : '';
      }

      this.scrollRafId = window.requestAnimationFrame(step);
    };

    this.scrollRafId = window.requestAnimationFrame(step);
  }

  private scrollToActiveLine(
    activeIndex: number,
    hasInterim: boolean,
    isImmediateRebuild = false
  ): void {
    this.syncTrackFocalPadding();

    if (hasInterim) {
      if (!isImmediateRebuild && Date.now() < this.userManualScrollUntil) {
        return;
      }
      const bottomTarget = Math.max(0, this.bodyEl.scrollHeight - this.bodyEl.clientHeight);
      this.animateBodyScrollTo(bottomTarget, isImmediateRebuild);
      return;
    }

    if (activeIndex < 0) return;
    if (!isImmediateRebuild && Date.now() < this.userManualScrollUntil) {
      return;
    }

    const activeEl = this.bodyEl.querySelector<HTMLDivElement>(
      `.ll-line[data-index="${activeIndex}"]`
    );
    if (!activeEl) return;

    const trackOffsetTop = this.linesTrackEl ? this.linesTrackEl.offsetTop : 0;
    const lineCenterY = trackOffsetTop + activeEl.offsetTop + activeEl.offsetHeight * 0.5;
    const anchorRatio = 0.38;
    const targetTop = Math.max(0, lineCenterY - this.bodyEl.clientHeight * anchorRatio);

    this.animateBodyScrollTo(targetTop, isImmediateRebuild);
  }

  attachToMountTarget(nextTarget: HTMLElement): void {
    if (!nextTarget || this.hostEl.parentElement === nextTarget) return;
    nextTarget.appendChild(this.hostEl);
    if (this.state.prefs.viewMode !== 'subtitle') {
      const bounds = nextTarget.getBoundingClientRect();
      const cardWidth = Math.round(this.containerEl.getBoundingClientRect().width) || this.state.prefs.size?.width || 360;
      const maxX = Math.max(8, (bounds.width || window.innerWidth) - Math.min(cardWidth, 360));
      const maxY = Math.max(8, (bounds.height || window.innerHeight) - 180);
      const clampedX = Math.max(8, Math.min(maxX, this.state.prefs.position.x));
      const clampedY = Math.max(8, Math.min(maxY, this.state.prefs.position.y));
      this.containerEl.style.transform = `translate3d(${clampedX}px, ${clampedY}px, 0)`;
    }
  }

  setVisible(visible: boolean): void {
    this.hostEl.style.display = visible ? 'block' : 'none';
  }

  destroy(): void {
    this.cancelSmoothScroll();
    window.removeEventListener('keydown', this.boundTapKeyHandler, true);
    window.removeEventListener('keydown', this.boundShortcutKeyHandler, true);
    if (this.syncFeedbackTimer) window.clearTimeout(this.syncFeedbackTimer);
    this.hostEl.remove();
  }
}
