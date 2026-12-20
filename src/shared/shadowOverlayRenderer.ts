import {
  DEFAULT_OVERLAY_PREFS,
  TARGET_LANGUAGES,
  type AnnotatedLine,
  type AnnotatedTrack,
  type LiveDebugLogEntry,
  type LiveSessionStatus,
  type LrclibTrack,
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
} from './localPronunciation.ts';

export interface OverlayState {
  mode: PipelineMode;
  track: AnnotatedTrack | null;
  lines: AnnotatedLine[];
  currentTimeMs: number;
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
  onLoadCurrentSong?: () => void;
  onRefreshSong?: () => void;
  onSelectCandidate?: (candidate: LrclibTrack) => void;
  onManualSearchLrclib?: (query: string) => Promise<LrclibTrack[]>;
  onSaveCustomTimings?: (updatedLines: AnnotatedLine[]) => void;
  onLookupWord?: (params: { word: string; line: string }) => Promise<WordBreakdown>;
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
  padding: 14px 16px 18px;
  scroll-behavior: smooth;
  position: relative;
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
  transition: transform 180ms cubic-bezier(0.16, 1, 0.3, 1), opacity 180ms ease, background 180ms ease;
  opacity: 0.44;
  transform: scale(0.985);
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
  opacity: 0.68;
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
  font-size: 16px;
  line-height: 1.45;
  font-weight: 500;
  color: #E2E8F0;
  user-select: text;
}

.ll-line.ll-active .ll-original {
  font-size: 20px;
  font-weight: 700;
  color: #FBBF24;
  letter-spacing: 0.01em;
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

.ll-pronunciation {
  font-size: 13px;
  line-height: 1.45;
  color: #CBD5E1;
  letter-spacing: 0.015em;
  user-select: text;
}

.ll-line.ll-active .ll-pronunciation {
  font-size: 14px;
  color: #FDE68A;
}

.ll-translation {
  font-size: 13.5px;
  line-height: 1.45;
  color: #94A0B8;
  user-select: text;
}

.ll-line.ll-active .ll-translation {
  font-size: 15px;
  color: #F8FAFC;
  font-weight: 500;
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
  margin-bottom: 10px;
  border-radius: 8px;
  background: rgba(245, 158, 11, 0.1);
  border: 1px solid rgba(245, 158, 11, 0.24);
  line-height: 1.45;
}

.ll-skeleton {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 8px 4px;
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

.ll-original {
  font-size: calc(15.5px * var(--ll-font-scale, 1));
}

.ll-pronunciation {
  font-size: calc(12.5px * var(--ll-font-scale, 1));
}

.ll-translation {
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

/* Optional Karaoke Sing-Along Mode (keeps Native Script biggest on top) */
.ll-karaoke-mode .ll-pronunciation {
  letter-spacing: 0.03em;
  word-spacing: 0.14em;
  font-weight: 500;
}

.ll-karaoke-mode .ll-line.ll-active .ll-pronunciation,
.ll-karaoke-mode .ll-collapsed-preview .ll-pronunciation {
  font-weight: 600;
  color: #FDE68A;
  background-image: linear-gradient(
    90deg,
    #FBBF24 0%,
    #FDE68A var(--ll-karaoke-pct, 100%),
    rgba(226, 232, 240, 0.56) var(--ll-karaoke-pct, 100%),
    rgba(226, 232, 240, 0.56) 100%
  );
  -webkit-background-clip: text;
  background-clip: text;
  -webkit-text-fill-color: transparent;
}

@media (prefers-reduced-motion: reduce) {
  .ll-karaoke-mode .ll-line.ll-active .ll-pronunciation,
  .ll-karaoke-mode .ll-collapsed-preview .ll-pronunciation {
    background-image: none;
    -webkit-text-fill-color: #FDE68A;
    color: #FDE68A;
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

.ll-hidden {
  display: none !important;
}
`;

/**
 * Self-contained Shadow DOM Floating Synced Lyrics Overlay.
 * Shared identically between the AI Studio Web Preview sandbox and the Chrome MV3 content script.
 */
export class ShadowLyricsOverlay {
  private hostEl: HTMLElement;
  private shadowRoot: ShadowRoot;
  private containerEl: HTMLDivElement;
  private headerEl: HTMLDivElement;
  private metaEl: HTMLSpanElement;
  private toolbarEl: HTMLDivElement;
  private drawerEl: HTMLDivElement;
  private drawerInputEl: HTMLInputElement;
  private drawerListEl: HTMLDivElement;
  private displayPanelEl: HTMLDivElement;
  private fontScaleInputEl: HTMLInputElement;
  private fontScaleValEl: HTMLSpanElement;
  private opacityInputEl: HTMLInputElement;
  private opacityValEl: HTMLSpanElement;
  private styleStandardBtn: HTMLButtonElement;
  private styleKaraokeBtn: HTMLButtonElement;
  private tapBannerEl: HTMLDivElement;
  private tapBannerTextEl: HTMLSpanElement;
  private wordPopoverEl: HTMLDivElement;
  private logsDrawerEl: HTMLDivElement;
  private logsListEl: HTMLDivElement;
  private bodyEl: HTMLDivElement;
  private collapsedEl: HTMLDivElement;
  private footerEl: HTMLDivElement;
  private exportMenuEl: HTMLDivElement;

  private barModeBtn: HTMLButtonElement;
  private displayBtn: HTMLButtonElement;
  private tapSyncBtn: HTMLButtonElement;
  private logsBtn: HTMLButtonElement;
  private matchesBtn: HTMLButtonElement;
  private refreshBtn: HTMLButtonElement;
  private origBtn: HTMLButtonElement;
  private pronBtn: HTMLButtonElement;
  private transBtn: HTMLButtonElement;
  private karaokeBtn: HTMLButtonElement;
  private langSelect: HTMLSelectElement;
  private offsetGroupEl: HTMLDivElement;
  private offsetValBtn: HTMLButtonElement;
  private collapseBtn: HTMLButtonElement;
  private copyBtn: HTMLButtonElement;

  private state: OverlayState;
  private callbacks: OverlayCallbacks;
  private lastActiveIndex = -2;
  private lastLinesSignature = '';
  private lastDrawerSignature = '';
  private lastLogsSignature = '';
  private exportMenuOpen = false;
  private matchDrawerOpen = false;
  private displayPanelOpen = false;
  private isSearchingManual = false;
  private manualCandidates: LrclibTrack[] | null = null;
  private tapSyncActive = false;
  private tapSyncCursor = 0;
  private tapDraftTimestamps: number[] = [];
  private wordLookupCache = new Map<string, WordBreakdown>();
  private wordPopoverOpen = false;
  private wordPopoverSeq = 0;
  private syncFeedbackText = '';
  private syncFeedbackTimer: number | null = null;
  private isDragging = false;
  private dragOffset = { x: 0, y: 0 };
  private boundsContainer: HTMLElement | null;
  private boundTapKeyHandler: (e: KeyboardEvent) => void;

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

    // Header (drag handle)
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
    this.barModeBtn.textContent = 'Bar';
    this.barModeBtn.title = 'Toggle bottom Subtitle Bar mode';
    this.barModeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const nextMode = this.state.prefs.viewMode === 'subtitle' ? 'card' : 'subtitle';
      this.callbacks.onUpdatePrefs({ viewMode: nextMode });
    });

    this.displayBtn = document.createElement('button');
    this.displayBtn.className = 'll-icon-btn';
    this.displayBtn.type = 'button';
    this.displayBtn.textContent = 'Aa';
    this.displayBtn.title = 'Display settings: font size, opacity & Karaoke style';
    this.displayBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.displayPanelOpen = !this.displayPanelOpen;
      this.displayBtn.dataset.active = String(this.displayPanelOpen);
      this.displayPanelEl.classList.toggle('ll-hidden', !this.displayPanelOpen);
    });

    this.tapSyncBtn = document.createElement('button');
    this.tapSyncBtn.className = 'll-icon-btn';
    this.tapSyncBtn.type = 'button';
    this.tapSyncBtn.textContent = 'Tap Sync';
    this.tapSyncBtn.title = 'Press Spacebar on each sung line to record exact timestamps';
    this.tapSyncBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.tapSyncActive) {
        this.cancelTapSync();
      } else {
        this.startTapSync();
      }
    });

    this.logsBtn = document.createElement('button');
    this.logsBtn.className = 'll-icon-btn';
    this.logsBtn.type = 'button';
    this.logsBtn.textContent = 'Logs';
    this.logsBtn.title = 'Toggle live under-the-hood capture & sync logs';
    this.logsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.callbacks.onUpdatePrefs({ showLogs: !this.state.prefs.showLogs });
    });

    this.matchesBtn = document.createElement('button');
    this.matchesBtn.className = 'll-icon-btn';
    this.matchesBtn.type = 'button';
    this.matchesBtn.textContent = 'Matches';
    this.matchesBtn.title = 'Switch lyrics version or search LRCLIB / Kugou / NetEase';
    this.matchesBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleMatchDrawer(!this.matchDrawerOpen);
    });

    this.refreshBtn = document.createElement('button');
    this.refreshBtn.className = 'll-icon-btn';
    this.refreshBtn.type = 'button';
    this.refreshBtn.textContent = 'Refresh';
    this.refreshBtn.title = 'Re-fetch native lyrics for this song (bypass cache)';
    this.refreshBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.manualCandidates = null;
      this.callbacks.onRefreshSong?.();
    });

    this.copyBtn = document.createElement('button');
    this.copyBtn.className = 'll-icon-btn';
    this.copyBtn.type = 'button';
    this.copyBtn.textContent = 'Export';
    this.copyBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.exportMenuOpen = !this.exportMenuOpen;
      this.exportMenuEl.classList.toggle('ll-hidden', !this.exportMenuOpen);
    });

    this.collapseBtn = document.createElement('button');
    this.collapseBtn.className = 'll-icon-btn';
    this.collapseBtn.type = 'button';
    this.collapseBtn.textContent = 'Collapse';
    this.collapseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.callbacks.onUpdatePrefs({ collapsed: !this.state.prefs.collapsed });
    });

    headerActions.append(
      this.barModeBtn,
      this.displayBtn,
      this.tapSyncBtn,
      this.logsBtn,
      this.matchesBtn,
      this.refreshBtn,
      this.copyBtn,
      this.collapseBtn
    );

    if (callbacks.onClose) {
      const closeBtn = document.createElement('button');
      closeBtn.className = 'll-icon-btn';
      closeBtn.type = 'button';
      closeBtn.textContent = 'Hide';
      closeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        callbacks.onClose?.();
      });
      headerActions.append(closeBtn);
    }

    this.headerEl.append(brandGroup, headerActions);

    // Export dropdown menu
    this.exportMenuEl = document.createElement('div');
    this.exportMenuEl.className = 'll-export-menu ll-hidden';
    const exportOptions: Array<{ label: string; action: () => void }> = [
      { label: 'Copy transcript', action: () => this.handleCopy('txt') },
      { label: 'Download Text (.txt)', action: () => this.handleDownload('txt') },
      { label: 'Download Markdown (.md)', action: () => this.handleDownload('md') },
      { label: 'Download Synced (.lrc)', action: () => this.handleDownload('lrc') },
    ];
    for (const opt of exportOptions) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'll-export-item';
      item.textContent = opt.label;
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        this.exportMenuOpen = false;
        this.exportMenuEl.classList.add('ll-hidden');
        opt.action();
      });
      this.exportMenuEl.appendChild(item);
    }

    // Toolbar (independent toggles + target language + sync offset)
    this.toolbarEl = document.createElement('div');
    this.toolbarEl.className = 'll-toolbar';

    const toggleGroup = document.createElement('div');
    toggleGroup.className = 'll-toggle-group';

    this.origBtn = this.makeToggleBtn('Original', () => {
      this.callbacks.onUpdatePrefs({ showOriginal: !this.state.prefs.showOriginal });
    });
    this.pronBtn = this.makeToggleBtn('Pronunciation', () => {
      this.callbacks.onUpdatePrefs({ showPronunciation: !this.state.prefs.showPronunciation });
    });
    this.transBtn = this.makeToggleBtn('Translation', () => {
      this.callbacks.onUpdatePrefs({ showTranslation: !this.state.prefs.showTranslation });
    });
    this.karaokeBtn = this.makeToggleBtn('Karaoke', () => {
      const nextIsKaraoke = (this.state.prefs.pronunciationStyle ?? 'standard') !== 'karaoke';
      this.callbacks.onUpdatePrefs({
        pronunciationStyle: nextIsKaraoke ? 'karaoke' : 'standard',
        ...(nextIsKaraoke && !this.state.prefs.showPronunciation ? { showPronunciation: true } : {}),
      });
      this.showSyncFeedback(
        nextIsKaraoke ? 'Karaoke sing-along mode on' : 'Standard romanization mode'
      );
    });
    this.karaokeBtn.title =
      'Toggle Karaoke Sing-Along mode: syllable-paced Latin pronunciation with live line sweep';
    toggleGroup.append(this.origBtn, this.pronBtn, this.transBtn, this.karaokeBtn);

    const rightControls = document.createElement('div');
    rightControls.className = 'll-right-controls';

    this.langSelect = document.createElement('select');
    this.langSelect.className = 'll-select';
    this.langSelect.setAttribute('aria-label', 'Target translation language');
    for (const lang of TARGET_LANGUAGES) {
      const opt = document.createElement('option');
      opt.value = lang;
      opt.textContent = lang;
      this.langSelect.appendChild(opt);
    }
    this.langSelect.addEventListener('change', () => {
      this.callbacks.onTargetLanguageChange(this.langSelect.value);
    });

    this.offsetGroupEl = document.createElement('div');
    this.offsetGroupEl.className = 'll-offset-group';

    const minusBtn = document.createElement('button');
    minusBtn.type = 'button';
    minusBtn.className = 'll-offset-btn';
    minusBtn.textContent = '-0.5s';
    minusBtn.title = 'Shift lyrics earlier by 0.5s';
    minusBtn.addEventListener('click', () => {
      this.callbacks.onUpdatePrefs({ offsetMs: this.state.prefs.offsetMs - 500 });
    });

    this.offsetValBtn = document.createElement('button');
    this.offsetValBtn.type = 'button';
    this.offsetValBtn.className = 'll-offset-val';
    this.offsetValBtn.title = 'Click to reset timing offset to 0.0s';
    this.offsetValBtn.addEventListener('click', () => {
      this.callbacks.onUpdatePrefs({ offsetMs: 0 });
      this.showSyncFeedback('Timing offset reset to 0.0s');
    });

    const plusBtn = document.createElement('button');
    plusBtn.type = 'button';
    plusBtn.className = 'll-offset-btn';
    plusBtn.textContent = '+0.5s';
    plusBtn.title = 'Shift lyrics later by 0.5s';
    plusBtn.addEventListener('click', () => {
      this.callbacks.onUpdatePrefs({ offsetMs: this.state.prefs.offsetMs + 500 });
    });

    this.offsetGroupEl.append(minusBtn, this.offsetValBtn, plusBtn);
    rightControls.append(this.langSelect, this.offsetGroupEl);
    this.toolbarEl.append(toggleGroup, rightControls);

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

    const styleGroup = document.createElement('div');
    styleGroup.className = 'll-style-group';
    const styleLbl = document.createElement('span');
    styleLbl.textContent = 'Style';
    const segGroup = document.createElement('div');
    segGroup.className = 'll-seg-group';
    segGroup.setAttribute('role', 'group');
    segGroup.setAttribute('aria-label', 'Pronunciation style');

    this.styleStandardBtn = document.createElement('button');
    this.styleStandardBtn.type = 'button';
    this.styleStandardBtn.className = 'll-seg-btn';
    this.styleStandardBtn.textContent = 'Standard';
    this.styleStandardBtn.title =
      'Standard singable romanization (tone-marked Pinyin, Jyutping, Hepburn Romaji, Revised Korean)';
    this.styleStandardBtn.dataset.active = 'true';
    this.styleStandardBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.callbacks.onUpdatePrefs({ pronunciationStyle: 'standard' });
    });

    this.styleKaraokeBtn = document.createElement('button');
    this.styleKaraokeBtn.type = 'button';
    this.styleKaraokeBtn.className = 'll-seg-btn';
    this.styleKaraokeBtn.textContent = 'Karaoke';
    this.styleKaraokeBtn.title =
      'Karaoke Sing-Along mode: syllable-paced Latin pronunciation with live line sweep';
    this.styleKaraokeBtn.dataset.active = 'false';
    this.styleKaraokeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.callbacks.onUpdatePrefs({ pronunciationStyle: 'karaoke' });
    });

    segGroup.append(this.styleStandardBtn, this.styleKaraokeBtn);
    styleGroup.append(styleLbl, segGroup);

    this.displayPanelEl.append(fontGroup, opGroup, styleGroup);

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
    logsTitle.textContent = 'Under the Hood · Live Pipeline Logs';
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

    this.containerEl.append(
      this.headerEl,
      this.exportMenuEl,
      this.toolbarEl,
      this.displayPanelEl,
      this.tapBannerEl,
      this.wordPopoverEl,
      this.drawerEl,
      this.bodyEl,
      this.collapsedEl,
      this.logsDrawerEl,
      this.footerEl
    );

    this.boundTapKeyHandler = (e: KeyboardEvent) => this.handleTapSyncKeydown(e);
    this.bindDragging();
    this.shadowRoot.addEventListener('click', () => {
      if (this.exportMenuOpen) {
        this.exportMenuOpen = false;
        this.exportMenuEl.classList.add('ll-hidden');
      }
    });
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
    this.callbacks.onSaveCustomTimings?.(updated);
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
    const IntlAny = Intl as unknown as {
      Segmenter?: new (
        locale?: string,
        opts?: { granularity: 'word' }
      ) => { segment: (input: string) => Iterable<{ segment: string; isWordLike?: boolean }> };
    };
    if (typeof IntlAny.Segmenter === 'function') {
      try {
        const segmenter = new IntlAny.Segmenter(undefined, { granularity: 'word' });
        const out: Array<{ text: string; clickable: boolean }> = [];
        for (const seg of segmenter.segment(text)) {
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
    } else {
      leftHint.textContent =
        mode === 'lrc'
          ? 'Click word for meaning · Click row to seek · Hover for Sync here'
          : 'Vocal-EQ 5.5s WAV · Synced to player clock · Toggle Logs to inspect';
    }
    const rightHint = document.createElement('span');
    rightHint.style.fontFamily = '"JetBrains Mono", ui-monospace, monospace';
    rightHint.style.fontVariantNumeric = 'tabular-nums';
    rightHint.textContent =
      mode === 'lrc'
        ? `${formatTimestamp(currentTimeMs)} · ${lines.length} lines`
        : `${formatTimestamp(currentTimeMs)} · ${lines.length} lines captured`;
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

    // Reset manual search results if user switched songs
    if (track?.videoId && prevVideoId && track.videoId !== prevVideoId) {
      this.manualCandidates = null;
      this.drawerInputEl.value = nextState.searchQueryHint || '';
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

    const isSubtitleBar = prefs.viewMode === 'subtitle';
    this.containerEl.classList.toggle('ll-subtitle-mode', isSubtitleBar);
    this.barModeBtn.textContent = isSubtitleBar ? 'Card' : 'Bar';
    this.barModeBtn.dataset.active = String(isSubtitleBar);

    const pronStyle = prefs.pronunciationStyle ?? 'standard';
    const isKaraoke = pronStyle === 'karaoke';
    this.containerEl.classList.toggle('ll-karaoke-mode', isKaraoke);
    this.styleStandardBtn.dataset.active = String(!isKaraoke);
    this.styleKaraokeBtn.dataset.active = String(isKaraoke);
    this.karaokeBtn.dataset.active = String(isKaraoke);

    // Position via compositor-only translate3d (in Card mode)
    if (!this.isDragging && !isSubtitleBar) {
      this.containerEl.style.transform = `translate3d(${prefs.position.x}px, ${prefs.position.y}px, 0)`;
    }

    // Header metadata
    const metaParts: string[] = [];
    if (mode === 'live') {
      metaParts.push(
        liveStatus === 'listening'
          ? 'Live Vocal Capture'
          : liveStatus === 'reconnecting'
            ? 'Reconnecting'
            : liveStatus === 'connecting'
              ? 'Connecting Audio'
              : 'Live Mode'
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

    // Header button visibility
    const showMatchTools =
      mode === 'lrc' &&
      Boolean(
        this.callbacks.onSelectCandidate ||
          this.callbacks.onManualSearchLrclib ||
          this.callbacks.onTranscribeYouTubeVideo
      );
    this.matchesBtn.classList.toggle('ll-hidden', !showMatchTools || isSubtitleBar);
    const candCount = (this.manualCandidates ?? candidates ?? []).length;
    this.matchesBtn.textContent = candCount > 0 ? `Matches (${candCount})` : 'Matches';
    this.matchesBtn.dataset.active = String(this.matchDrawerOpen);

    this.refreshBtn.classList.toggle(
      'll-hidden',
      mode !== 'lrc' || !this.callbacks.onRefreshSong || isSubtitleBar
    );
    this.tapSyncBtn.classList.toggle(
      'll-hidden',
      mode !== 'lrc' || lines.length === 0 || !this.callbacks.onSaveCustomTimings || isSubtitleBar
    );

    const compactView = prefs.collapsed || isSubtitleBar;

    // Collapse / Subtitle Bar state
    this.containerEl.classList.toggle('ll-collapsed', prefs.collapsed && !isSubtitleBar);
    this.collapseBtn.classList.toggle('ll-hidden', isSubtitleBar);
    this.collapseBtn.textContent = prefs.collapsed ? 'Expand' : 'Collapse';
    this.toolbarEl.classList.toggle('ll-hidden', compactView);
    this.displayPanelEl.classList.toggle('ll-hidden', !this.displayPanelOpen || (prefs.collapsed && !isSubtitleBar));
    this.drawerEl.classList.toggle('ll-hidden', compactView || !this.matchDrawerOpen);
    this.bodyEl.classList.toggle('ll-hidden', compactView);
    this.footerEl.classList.toggle('ll-hidden', compactView);
    this.collapsedEl.classList.toggle('ll-hidden', !compactView);

    this.renderLogsDrawer();

    // Toggle active states
    this.origBtn.dataset.active = String(prefs.showOriginal);
    this.pronBtn.dataset.active = String(prefs.showPronunciation);
    this.transBtn.dataset.active = String(prefs.showTranslation);

    // Target language select
    if (this.langSelect.value !== prefs.targetLanguage) {
      this.langSelect.value = prefs.targetLanguage;
    }

    // Timing offset controls (visible in Synced LRC mode)
    this.offsetGroupEl.classList.toggle('ll-hidden', mode !== 'lrc');
    const sec = prefs.offsetMs / 1000;
    this.offsetValBtn.textContent = `${sec > 0 ? '+' : ''}${sec.toFixed(1)}s`;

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

    // Check if full line list DOM needs rebuild or only active highlight update
    const signature = [
      mode,
      this.tapSyncActive ? `tap:${this.tapSyncCursor}` : 'notap',
      track?.isTimingEstimated ? 'est' : 'synced',
      isLoading ? `busy:${loadingLabel ?? ''}` : 'idle',
      error ? `err:${error}` : 'ok',
      prefs.showOriginal,
      prefs.showPronunciation,
      prefs.showTranslation,
      pronStyle,
      interimText,
      lines.map((l) => `${l.id}:${l.startTimeMs}:${l.pronunciation.length}:${l.translation.length}`).join('|'),
    ].join('::');

    if (signature !== this.lastLinesSignature) {
      this.lastLinesSignature = signature;
      this.renderAllLines(
        lines,
        activeIndex,
        interimText,
        isLoading ? loadingLabel : undefined,
        !isLoading && error ? error : undefined
      );
      this.lastActiveIndex = activeIndex;
      this.scrollToActiveLine(activeIndex, Boolean(interimText));
    } else if (activeIndex !== this.lastActiveIndex) {
      this.updateActiveClasses(activeIndex);
      this.lastActiveIndex = activeIndex;
      this.scrollToActiveLine(activeIndex, Boolean(interimText));
    }

    this.updateKaraokeProgress(lines, activeIndex, currentTimeMs, prefs.offsetMs, isKaraoke, false);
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
    compactView: boolean
  ): void {
    const pct = isKaraoke
      ? this.computeKaraokePct(lines, activeIndex, currentTimeMs, offsetMs)
      : 100;
    if (compactView) {
      this.collapsedEl.style.setProperty('--ll-karaoke-pct', `${pct}%`);
      return;
    }
    const activeRow = this.bodyEl.querySelector<HTMLDivElement>('.ll-line.ll-active');
    if (activeRow) {
      activeRow.style.setProperty('--ll-karaoke-pct', `${pct}%`);
    }
  }

  private renderCollapsedPreview(
    lines: AnnotatedLine[],
    activeIndex: number,
    interimText: string
  ): void {
    this.collapsedEl.textContent = '';
    const { prefs } = this.state;

    if (interimText) {
      const txt = document.createElement('div');
      txt.className = 'll-original';
      txt.style.color = '#FBBF24';
      txt.textContent = interimText;
      this.collapsedEl.appendChild(txt);
      return;
    }

    const line = lines[activeIndex >= 0 ? activeIndex : 0];
    if (!line) {
      const idle = document.createElement('div');
      idle.className = 'll-translation';
      idle.textContent = this.state.track?.isInstrumental
        ? 'Instrumental track · No vocals'
        : 'Ready for lyrics';
      this.collapsedEl.appendChild(idle);
      return;
    }

    if (prefs.showOriginal) {
      const orig = document.createElement('div');
      orig.className = 'll-original';
      orig.style.color = '#FBBF24';
      orig.style.fontWeight = '700';
      orig.textContent = line.original;
      this.collapsedEl.appendChild(orig);
    }
    if (prefs.showPronunciation && line.pronunciation) {
      const formattedPron = this.formatPronunciation(line.pronunciation);
      if (formattedPron) {
        const pron = document.createElement('div');
        pron.className = 'll-pronunciation';
        pron.textContent = formattedPron;
        this.collapsedEl.appendChild(pron);
      }
    }
    if (prefs.showTranslation && line.translation) {
      const trans = document.createElement('div');
      trans.className = 'll-translation';
      trans.style.color = '#F8FAFC';
      trans.textContent = line.translation;
      this.collapsedEl.appendChild(trans);
    }
  }

  private renderAllLines(
    lines: AnnotatedLine[],
    activeIndex: number,
    interimText: string,
    busyLabel?: string,
    errorBanner?: string
  ): void {
    const { prefs, mode, track } = this.state;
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
        'Plain native lyrics (no timestamps on LRCLIB) · Hover any line and click "Sync here", or use Live Listening.';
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
    }

    lines.forEach((line, idx) => {
      const row = document.createElement('div');
      row.className = 'll-line';
      row.dataset.index = String(idx);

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
      } else if (mode === 'lrc' && this.callbacks.onSeekToMs) {
        row.classList.add('ll-clickable');
        row.title = `Click row to seek · Click any word for meaning`;
        row.addEventListener('click', () => {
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

      if (prefs.showOriginal || !hasVisibleAnnotated) {
        const orig = document.createElement('div');
        orig.className = 'll-original';
        if (!prefs.showOriginal && !hasVisibleAnnotated) {
          orig.style.opacity = '0.65';
        }
        if (!this.tapSyncActive && this.callbacks.onLookupWord) {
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
              orig.appendChild(span);
            } else {
              orig.appendChild(document.createTextNode(tok.text));
            }
          }
        } else {
          orig.textContent = line.original;
        }
        head.appendChild(orig);
      }

      const rightCluster = document.createElement('div');
      rightCluster.className = 'll-line-right';

      if (mode === 'lrc' && !this.tapSyncActive) {
        const syncBtn = document.createElement('button');
        syncBtn.type = 'button';
        syncBtn.className = 'll-sync-btn';
        syncBtn.textContent = 'Sync here';
        syncBtn.title = 'Lock this lyric line to the exact current playback time';
        syncBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          const lockedOffsetMs = Math.round(line.startTimeMs - this.state.currentTimeMs);
          this.callbacks.onUpdatePrefs({ offsetMs: lockedOffsetMs });
          const sec = lockedOffsetMs / 1000;
          const formatted = `${sec > 0 ? '+' : ''}${sec.toFixed(1)}s`;
          this.showSyncFeedback(
            `Synced to ${formatTimestamp(this.state.currentTimeMs)} · offset ${formatted} saved`
          );
        });
        rightCluster.appendChild(syncBtn);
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

      if (prefs.showPronunciation && line.pronunciation) {
        const formattedPron = this.formatPronunciation(line.pronunciation);
        if (formattedPron) {
          const pron = document.createElement('div');
          pron.className = 'll-pronunciation';
          pron.textContent = formattedPron;
          row.appendChild(pron);
        }
      }

      if (prefs.showTranslation && line.translation) {
        const trans = document.createElement('div');
        trans.className = 'll-translation';
        trans.textContent = line.translation;
        row.appendChild(trans);
      }

      this.bodyEl.appendChild(row);
    });

    if (interimText) {
      const interimBox = document.createElement('div');
      interimBox.className = 'll-interim';
      const label = document.createElement('div');
      label.className = 'll-interim-label';
      label.textContent = 'Listening · Interim caption';
      const text = document.createElement('div');
      text.className = 'll-interim-text';
      text.textContent = interimText;
      interimBox.append(label, text);
      this.bodyEl.appendChild(interimBox);
    }
  }

  private updateActiveClasses(activeIndex: number): void {
    const rows = this.bodyEl.querySelectorAll<HTMLDivElement>('.ll-line');
    rows.forEach((row, idx) => {
      row.classList.toggle('ll-active', idx === activeIndex);
      row.classList.toggle('ll-near', idx !== activeIndex && Math.abs(idx - activeIndex) === 1);
    });
  }

  private scrollToActiveLine(activeIndex: number, hasInterim: boolean): void {
    if (hasInterim) {
      this.bodyEl.scrollTop = this.bodyEl.scrollHeight;
      return;
    }
    if (activeIndex < 0) return;
    const activeEl = this.bodyEl.querySelector<HTMLDivElement>(
      `.ll-line[data-index="${activeIndex}"]`
    );
    if (!activeEl) return;
    const targetTop = activeEl.offsetTop - this.bodyEl.clientHeight * 0.36;
    this.bodyEl.scrollTo({
      top: Math.max(0, targetTop),
      behavior: 'smooth',
    });
  }

  setVisible(visible: boolean): void {
    this.hostEl.style.display = visible ? 'block' : 'none';
  }

  destroy(): void {
    window.removeEventListener('keydown', this.boundTapKeyHandler, true);
    if (this.syncFeedbackTimer) window.clearTimeout(this.syncFeedbackTimer);
    this.hostEl.remove();
  }
}
