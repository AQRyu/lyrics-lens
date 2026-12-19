import {
  DEFAULT_OVERLAY_PREFS,
  TARGET_LANGUAGES,
  type AnnotatedLine,
  type AnnotatedTrack,
  type LiveSessionStatus,
  type OverlayPreferences,
  type PipelineMode,
} from './types.ts';
import {
  exportTranscript,
  findActiveLineIndex,
  formatTimestamp,
  type ExportFormat,
} from './lrcParser.ts';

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
  emptyPrompt?: string;
  emptyActionLabel?: string;
  prefs: OverlayPreferences;
}

export interface OverlayCallbacks {
  onUpdatePrefs: (partial: Partial<OverlayPreferences>) => void;
  onTargetLanguageChange: (language: string) => void;
  onSeekToMs?: (ms: number) => void;
  onLoadCurrentSong?: () => void;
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
  width: min(560px, calc(100% - 28px));
  z-index: 2147483640;
  background: rgba(11, 13, 17, 0.84);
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

.ll-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 14px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  cursor: grab;
  background: rgba(18, 21, 28, 0.65);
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
  font-size: 12px;
  color: #94A0B8;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ll-header-actions {
  display: flex;
  align-items: center;
  gap: 6px;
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
  height: 28px;
  padding: 0 9px;
  border-radius: 7px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  white-space: nowrap;
  transition: background 150ms ease, color 150ms ease, border-color 150ms ease;
}

.ll-icon-btn:hover {
  background: rgba(255, 255, 255, 0.11);
  color: #FFFFFF;
  border-color: rgba(255, 255, 255, 0.2);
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
  min-width: 44px;
  text-align: center;
  cursor: pointer;
  background: transparent;
  border: none;
}

.ll-body {
  max-height: 270px;
  overflow-y: auto;
  padding: 16px 16px 18px;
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
  opacity: 0.82;
  background: rgba(255, 255, 255, 0.05);
}

.ll-line.ll-near {
  opacity: 0.66;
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
  color: rgba(251, 191, 36, 0.85);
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
  padding: 24px 14px;
  text-align: center;
  color: #94A0B8;
  font-size: 13.5px;
  line-height: 1.5;
}

.ll-error {
  color: #FCA5A5;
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
  padding: 6px 14px;
  border-top: 1px solid rgba(255, 255, 255, 0.06);
  font-size: 11px;
  color: #7D879C;
  background: rgba(11, 13, 17, 0.5);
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
  private bodyEl: HTMLDivElement;
  private collapsedEl: HTMLDivElement;
  private footerEl: HTMLDivElement;
  private exportMenuEl: HTMLDivElement;

  private origBtn: HTMLButtonElement;
  private pronBtn: HTMLButtonElement;
  private transBtn: HTMLButtonElement;
  private langSelect: HTMLSelectElement;
  private offsetGroupEl: HTMLDivElement;
  private offsetValBtn: HTMLButtonElement;
  private collapseBtn: HTMLButtonElement;
  private copyBtn: HTMLButtonElement;

  private state: OverlayState;
  private callbacks: OverlayCallbacks;
  private lastActiveIndex = -2;
  private lastLinesSignature = '';
  private exportMenuOpen = false;
  private isDragging = false;
  private dragOffset = { x: 0, y: 0 };
  private boundsContainer: HTMLElement | null;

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
    grip.append(document.createElement('span'), document.createElement('span'), document.createElement('span'));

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

    headerActions.append(this.copyBtn, this.collapseBtn);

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
    toggleGroup.append(this.origBtn, this.pronBtn, this.transBtn);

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
    this.offsetValBtn.title = 'Click to reset timing offset';
    this.offsetValBtn.addEventListener('click', () => {
      this.callbacks.onUpdatePrefs({ offsetMs: 0 });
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

    // Body (scrollable karaoke list)
    this.bodyEl = document.createElement('div');
    this.bodyEl.className = 'll-body';

    // Collapsed active-line preview
    this.collapsedEl = document.createElement('div');
    this.collapsedEl.className = 'll-collapsed-preview ll-hidden';

    // Quiet footer hint
    this.footerEl = document.createElement('div');
    this.footerEl.className = 'll-footer-hint';

    this.containerEl.append(
      this.headerEl,
      this.exportMenuEl,
      this.toolbarEl,
      this.bodyEl,
      this.collapsedEl,
      this.footerEl
    );

    this.bindDragging();
    this.shadowRoot.addEventListener('click', () => {
      if (this.exportMenuOpen) {
        this.exportMenuOpen = false;
        this.exportMenuEl.classList.add('ll-hidden');
      }
    });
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
    this.state = nextState;
    const { prefs, mode, track, lines, currentTimeMs, interimText, liveStatus, isLoading, loadingLabel, error } =
      nextState;

    // Position via compositor-only translate3d
    if (!this.isDragging) {
      this.containerEl.style.transform = `translate3d(${prefs.position.x}px, ${prefs.position.y}px, 0)`;
    }

    // Header metadata (clean unboxed text with · separators)
    const metaParts: string[] = [];
    if (mode === 'live') {
      metaParts.push(
        liveStatus === 'listening'
          ? 'Live Listening'
          : liveStatus === 'reconnecting'
            ? 'Reconnecting session'
            : liveStatus === 'connecting'
              ? 'Connecting Live API'
              : 'Live Mode'
      );
    } else if (track?.detectedLanguage) {
      metaParts.push(track.detectedLanguage);
      if (track.pronunciationSystem) metaParts.push(track.pronunciationSystem);
      if (nextState.isSavedFromCache) metaParts.push('Saved');
    }
    this.metaEl.textContent = metaParts.join(' · ');

    // Collapse state
    this.containerEl.classList.toggle('ll-collapsed', prefs.collapsed);
    this.collapseBtn.textContent = prefs.collapsed ? 'Expand' : 'Collapse';
    this.toolbarEl.classList.toggle('ll-hidden', prefs.collapsed);
    this.bodyEl.classList.toggle('ll-hidden', prefs.collapsed);
    this.footerEl.classList.toggle('ll-hidden', prefs.collapsed);
    this.collapsedEl.classList.toggle('ll-hidden', !prefs.collapsed);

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

    // Collapsed view render
    if (prefs.collapsed) {
      this.renderCollapsedPreview(lines, activeIndex, interimText);
      return;
    }

    // Footer metadata
    this.footerEl.textContent = '';
    const leftHint = document.createElement('span');
    leftHint.textContent =
      mode === 'lrc'
        ? 'Click any line to seek · Drag header to move'
        : 'Real-time 16 kHz PCM transcription · Drag header to move';
    const rightHint = document.createElement('span');
    rightHint.style.fontFamily = '"JetBrains Mono", ui-monospace, monospace';
    rightHint.style.fontVariantNumeric = 'tabular-nums';
    rightHint.textContent =
      mode === 'lrc'
        ? `${formatTimestamp(currentTimeMs)} · ${lines.length} lines`
        : `${lines.length} lines captured`;
    this.footerEl.append(leftHint, rightHint);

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

    if (error && lines.length === 0) {
      this.lastLinesSignature = `error:${error}`;
      this.bodyEl.textContent = '';
      const errBox = document.createElement('div');
      errBox.className = 'll-error';
      errBox.textContent = error;
      this.bodyEl.appendChild(errBox);
      return;
    }

    if (lines.length === 0 && !interimText) {
      const emptySig = `empty:${nextState.emptyPrompt ?? ''}:${nextState.emptyActionLabel ?? ''}`;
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

      if (nextState.emptyActionLabel && this.callbacks.onLoadCurrentSong) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = nextState.emptyActionLabel;
        btn.style.marginTop = '12px';
        btn.style.padding = '7px 14px';
        btn.style.borderRadius = '8px';
        btn.style.border = 'none';
        btn.style.background = '#F59E0B';
        btn.style.color = '#0B0D11';
        btn.style.fontFamily = 'inherit';
        btn.style.fontSize = '12px';
        btn.style.fontWeight = '600';
        btn.style.cursor = 'pointer';
        btn.addEventListener('click', () => {
          this.callbacks.onLoadCurrentSong?.();
        });
        empty.appendChild(btn);
      }

      this.bodyEl.appendChild(empty);
      return;
    }

    // Check if full line list DOM needs rebuild or only active highlight update
    const signature = [
      mode,
      isLoading ? `busy:${loadingLabel ?? ''}` : 'idle',
      error ? `err:${error}` : 'ok',
      prefs.showOriginal,
      prefs.showPronunciation,
      prefs.showTranslation,
      interimText,
      lines.map((l) => `${l.id}:${l.pronunciation.length}:${l.translation.length}`).join('|'),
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
      idle.textContent = 'Ready for lyrics';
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
      const pron = document.createElement('div');
      pron.className = 'll-pronunciation';
      pron.textContent = line.pronunciation;
      this.collapsedEl.appendChild(pron);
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
    const { prefs, mode } = this.state;
    this.bodyEl.textContent = '';

    if (busyLabel) {
      const banner = document.createElement('div');
      banner.style.fontSize = '12px';
      banner.style.color = '#FBBF24';
      banner.style.padding = '7px 10px';
      banner.style.marginBottom = '10px';
      banner.style.borderRadius = '8px';
      banner.style.background = 'rgba(245, 158, 11, 0.1)';
      banner.style.border = '1px solid rgba(245, 158, 11, 0.25)';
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
    }

    lines.forEach((line, idx) => {
      const row = document.createElement('div');
      row.className = 'll-line';
      row.dataset.index = String(idx);

      if (mode === 'lrc' && this.callbacks.onSeekToMs) {
        row.classList.add('ll-clickable');
        row.title = `Seek to ${formatTimestamp(line.startTimeMs)}`;
        row.addEventListener('click', () => {
          this.callbacks.onSeekToMs?.(line.startTimeMs);
        });
      }

      if (idx === activeIndex) {
        row.classList.add('ll-active');
      } else if (Math.abs(idx - activeIndex) === 1) {
        row.classList.add('ll-near');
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
        orig.textContent = line.original;
        head.appendChild(orig);
      }

      const ts = document.createElement('span');
      ts.className = 'll-time-seek';
      ts.textContent = formatTimestamp(line.startTimeMs);
      head.appendChild(ts);
      row.appendChild(head);

      if (prefs.showPronunciation && line.pronunciation) {
        const pron = document.createElement('div');
        pron.className = 'll-pronunciation';
        pron.textContent = line.pronunciation;
        row.appendChild(pron);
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
    const activeEl = this.bodyEl.querySelector<HTMLDivElement>(`.ll-line[data-index="${activeIndex}"]`);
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
    this.hostEl.remove();
  }
}
