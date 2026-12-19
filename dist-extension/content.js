(() => {
  // src/shared/types.ts
  var TARGET_LANGUAGES = [
    "English",
    "Spanish",
    "French",
    "German",
    "Vietnamese",
    "Japanese",
    "Korean",
    "Chinese (Simplified)",
    "Portuguese"
  ];
  var DEFAULT_OVERLAY_PREFS = {
    showOriginal: true,
    showPronunciation: true,
    showTranslation: true,
    targetLanguage: "English",
    modelPreference: "auto",
    offsetMs: 0,
    collapsed: false,
    position: { x: 24, y: 24 }
  };

  // src/shared/lrcParser.ts
  var TIMESTAMP_REGEX = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g;
  function parseLrc(lrcText) {
    const results = [];
    const rawLines = lrcText.split(/\r?\n/);
    for (const rawLine of rawLines) {
      const timestamps = [];
      let match;
      TIMESTAMP_REGEX.lastIndex = 0;
      while ((match = TIMESTAMP_REGEX.exec(rawLine)) !== null) {
        const minutes = parseInt(match[1], 10);
        const seconds = parseInt(match[2], 10);
        const fracStr = match[3] ?? "0";
        const millis = fracStr.length === 1 ? parseInt(fracStr, 10) * 100 : fracStr.length === 2 ? parseInt(fracStr, 10) * 10 : parseInt(fracStr.slice(0, 3), 10);
        timestamps.push((minutes * 60 + seconds) * 1e3 + millis);
      }
      if (timestamps.length === 0) continue;
      const text = rawLine.replace(TIMESTAMP_REGEX, "").trim();
      if (!text) continue;
      for (const startTimeMs of timestamps) {
        results.push({ startTimeMs, original: text });
      }
    }
    return results.sort((a, b) => a.startTimeMs - b.startTimeMs);
  }
  function formatTimestamp(ms, includeCentiseconds = false) {
    const safeMs = Math.max(0, Math.round(ms));
    const totalSeconds = Math.floor(safeMs / 1e3);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    const centiseconds = Math.floor(safeMs % 1e3 / 10);
    const mm = String(minutes).padStart(2, "0");
    const ss = String(seconds).padStart(2, "0");
    if (!includeCentiseconds) return `${mm}:${ss}`;
    const cc = String(centiseconds).padStart(2, "0");
    return `${mm}:${ss}.${cc}`;
  }
  function findActiveLineIndex(lines, currentTimeMs, offsetMs = 0) {
    if (lines.length === 0) return -1;
    const adjusted = currentTimeMs + offsetMs;
    if (adjusted < lines[0].startTimeMs) return -1;
    let low = 0;
    let high = lines.length - 1;
    let result = 0;
    while (low <= high) {
      const mid = low + high >> 1;
      if (lines[mid].startTimeMs <= adjusted) {
        result = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    return result;
  }
  function cleanVideoTitle(rawTitle) {
    const cleaned = rawTitle.replace(/\s*[\[\(【（][^\]\)】）]*(official|mv|music\s*video|lyric|lyrics|audio|hd|4k|live|ver\.?|version|sub|eng|cc|feat\.?|ft\.?)[^\]\)】）]*[\]\)】）]/gi, "").replace(/\s*-\s*YouTube$/i, "").replace(/\s*\|\s*.*$/, "").replace(/\s{2,}/g, " ").trim();
    const separators = [" - ", " \u2013 ", " \u2014 ", " : ", " \u300C", " \u300A"];
    for (const sep of separators) {
      const idx = cleaned.indexOf(sep);
      if (idx > 0) {
        const artist = cleaned.slice(0, idx).trim();
        const title = cleaned.slice(idx + sep.length).replace(/[」》]+$/, "").trim();
        if (artist && title) {
          return { artist, title, query: `${artist} ${title}` };
        }
      }
    }
    return { artist: "", title: cleaned || rawTitle.trim(), query: cleaned || rawTitle.trim() };
  }
  function parsePlainLyricsToTimedLines(plainLyrics, durationSec = 180) {
    const rawLines = plainLyrics.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (rawLines.length === 0) return [];
    const totalMs = Math.max(3e4, Math.round(durationSec * 1e3));
    const introMs = Math.min(1e4, Math.round(totalMs * 0.06));
    const outroMs = Math.min(1e4, Math.round(totalMs * 0.06));
    const usableMs = Math.max(1e4, totalMs - introMs - outroMs);
    const stepMs = usableMs / Math.max(1, rawLines.length);
    return rawLines.map((original, idx) => ({
      startTimeMs: Math.round(introMs + idx * stepMs),
      original
    }));
  }
  function buildCacheKey(videoId, targetLanguage) {
    const normalizedId = videoId.trim().toLowerCase();
    const normalizedLang = targetLanguage.trim().toLowerCase();
    return `lyriclens:v1:${normalizedId}:${normalizedLang}`;
  }
  function exportTranscript(track, lines, format) {
    const title = track?.title || "Live LyricLens Session";
    const artist = track?.artist ? ` \u2014 ${track.artist}` : "";
    if (format === "lrc") {
      const header2 = [
        `[ti:${title}]`,
        track?.artist ? `[ar:${track.artist}]` : null,
        `[by:LyricLens (${track?.detectedLanguage || "Auto"} -> ${track?.targetLanguage || "English"})]`,
        ""
      ].filter((l) => l !== null).join("\n");
      const body2 = lines.map((line) => {
        const ts = `[${formatTimestamp(line.startTimeMs, true)}]`;
        const parts = [line.original];
        if (line.pronunciation) parts.push(`(${line.pronunciation})`);
        if (line.translation) parts.push(`\u2014 ${line.translation}`);
        return `${ts} ${parts.join(" ")}`;
      }).join("\n");
      return `${header2}${body2}`;
    }
    if (format === "md") {
      const meta = track ? `> Detected: **${track.detectedLanguage}** (${track.pronunciationSystem}) \xB7 Target: **${track.targetLanguage}**

` : "";
      const body2 = lines.map((line) => {
        const ts = `\`${formatTimestamp(line.startTimeMs)}\``;
        const rows = [`${ts} **${line.original}**`];
        if (line.pronunciation) rows.push(`  *${line.pronunciation}*`);
        if (line.translation) rows.push(`  ${line.translation}`);
        return rows.join("\n");
      }).join("\n\n");
      return `# ${title}${artist}

${meta}${body2}
`;
    }
    const header = `${title}${artist}
${"=".repeat(Math.min(60, (title + artist).length))}

`;
    const body = lines.map((line) => {
      const ts = `[${formatTimestamp(line.startTimeMs)}]`;
      const rows = [`${ts} ${line.original}`];
      if (line.pronunciation) rows.push(`        ${line.pronunciation}`);
      if (line.translation) rows.push(`        ${line.translation}`);
      return rows.join("\n");
    }).join("\n\n");
    return `${header}${body}
`;
  }

  // src/shared/shadowOverlayRenderer.ts
  var SHADOW_STYLES = `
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
  var ShadowLyricsOverlay = class {
    constructor(mountTarget, callbacks, options) {
      this.lastActiveIndex = -2;
      this.lastLinesSignature = "";
      this.exportMenuOpen = false;
      this.isDragging = false;
      this.dragOffset = { x: 0, y: 0 };
      this.callbacks = callbacks;
      this.boundsContainer = options?.boundsContainer ?? null;
      this.state = {
        mode: "lrc",
        track: null,
        lines: [],
        currentTimeMs: 0,
        interimText: "",
        liveStatus: "idle",
        isLoading: false,
        prefs: { ...DEFAULT_OVERLAY_PREFS }
      };
      this.hostEl = document.createElement("div");
      this.hostEl.id = "lyriclens-shadow-host";
      this.hostEl.style.setProperty("--ll-position", options?.positionMode ?? "fixed");
      mountTarget.appendChild(this.hostEl);
      this.shadowRoot = this.hostEl.attachShadow({ mode: "open" });
      const styleEl = document.createElement("style");
      styleEl.textContent = SHADOW_STYLES;
      this.shadowRoot.appendChild(styleEl);
      this.containerEl = document.createElement("div");
      this.containerEl.className = "ll-overlay";
      this.shadowRoot.appendChild(this.containerEl);
      this.headerEl = document.createElement("div");
      this.headerEl.className = "ll-header";
      const brandGroup = document.createElement("div");
      brandGroup.className = "ll-brand-group";
      const grip = document.createElement("div");
      grip.className = "ll-grip";
      grip.setAttribute("aria-hidden", "true");
      grip.append(document.createElement("span"), document.createElement("span"), document.createElement("span"));
      const titleWrap = document.createElement("div");
      titleWrap.className = "ll-title-wrap";
      const wordmark = document.createElement("span");
      wordmark.className = "ll-wordmark";
      wordmark.textContent = "LyricLens";
      this.metaEl = document.createElement("span");
      this.metaEl.className = "ll-meta-inline";
      titleWrap.append(wordmark, this.metaEl);
      brandGroup.append(grip, titleWrap);
      const headerActions = document.createElement("div");
      headerActions.className = "ll-header-actions";
      this.copyBtn = document.createElement("button");
      this.copyBtn.className = "ll-icon-btn";
      this.copyBtn.type = "button";
      this.copyBtn.textContent = "Export";
      this.copyBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.exportMenuOpen = !this.exportMenuOpen;
        this.exportMenuEl.classList.toggle("ll-hidden", !this.exportMenuOpen);
      });
      this.collapseBtn = document.createElement("button");
      this.collapseBtn.className = "ll-icon-btn";
      this.collapseBtn.type = "button";
      this.collapseBtn.textContent = "Collapse";
      this.collapseBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.callbacks.onUpdatePrefs({ collapsed: !this.state.prefs.collapsed });
      });
      headerActions.append(this.copyBtn, this.collapseBtn);
      if (callbacks.onClose) {
        const closeBtn = document.createElement("button");
        closeBtn.className = "ll-icon-btn";
        closeBtn.type = "button";
        closeBtn.textContent = "Hide";
        closeBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          callbacks.onClose?.();
        });
        headerActions.append(closeBtn);
      }
      this.headerEl.append(brandGroup, headerActions);
      this.exportMenuEl = document.createElement("div");
      this.exportMenuEl.className = "ll-export-menu ll-hidden";
      const exportOptions = [
        { label: "Copy transcript", action: () => this.handleCopy("txt") },
        { label: "Download Text (.txt)", action: () => this.handleDownload("txt") },
        { label: "Download Markdown (.md)", action: () => this.handleDownload("md") },
        { label: "Download Synced (.lrc)", action: () => this.handleDownload("lrc") }
      ];
      for (const opt of exportOptions) {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "ll-export-item";
        item.textContent = opt.label;
        item.addEventListener("click", (e) => {
          e.stopPropagation();
          this.exportMenuOpen = false;
          this.exportMenuEl.classList.add("ll-hidden");
          opt.action();
        });
        this.exportMenuEl.appendChild(item);
      }
      this.toolbarEl = document.createElement("div");
      this.toolbarEl.className = "ll-toolbar";
      const toggleGroup = document.createElement("div");
      toggleGroup.className = "ll-toggle-group";
      this.origBtn = this.makeToggleBtn("Original", () => {
        this.callbacks.onUpdatePrefs({ showOriginal: !this.state.prefs.showOriginal });
      });
      this.pronBtn = this.makeToggleBtn("Pronunciation", () => {
        this.callbacks.onUpdatePrefs({ showPronunciation: !this.state.prefs.showPronunciation });
      });
      this.transBtn = this.makeToggleBtn("Translation", () => {
        this.callbacks.onUpdatePrefs({ showTranslation: !this.state.prefs.showTranslation });
      });
      toggleGroup.append(this.origBtn, this.pronBtn, this.transBtn);
      const rightControls = document.createElement("div");
      rightControls.className = "ll-right-controls";
      this.langSelect = document.createElement("select");
      this.langSelect.className = "ll-select";
      this.langSelect.setAttribute("aria-label", "Target translation language");
      for (const lang of TARGET_LANGUAGES) {
        const opt = document.createElement("option");
        opt.value = lang;
        opt.textContent = lang;
        this.langSelect.appendChild(opt);
      }
      this.langSelect.addEventListener("change", () => {
        this.callbacks.onTargetLanguageChange(this.langSelect.value);
      });
      this.offsetGroupEl = document.createElement("div");
      this.offsetGroupEl.className = "ll-offset-group";
      const minusBtn = document.createElement("button");
      minusBtn.type = "button";
      minusBtn.className = "ll-offset-btn";
      minusBtn.textContent = "-0.5s";
      minusBtn.title = "Shift lyrics earlier by 0.5s";
      minusBtn.addEventListener("click", () => {
        this.callbacks.onUpdatePrefs({ offsetMs: this.state.prefs.offsetMs - 500 });
      });
      this.offsetValBtn = document.createElement("button");
      this.offsetValBtn.type = "button";
      this.offsetValBtn.className = "ll-offset-val";
      this.offsetValBtn.title = "Click to reset timing offset";
      this.offsetValBtn.addEventListener("click", () => {
        this.callbacks.onUpdatePrefs({ offsetMs: 0 });
      });
      const plusBtn = document.createElement("button");
      plusBtn.type = "button";
      plusBtn.className = "ll-offset-btn";
      plusBtn.textContent = "+0.5s";
      plusBtn.title = "Shift lyrics later by 0.5s";
      plusBtn.addEventListener("click", () => {
        this.callbacks.onUpdatePrefs({ offsetMs: this.state.prefs.offsetMs + 500 });
      });
      this.offsetGroupEl.append(minusBtn, this.offsetValBtn, plusBtn);
      rightControls.append(this.langSelect, this.offsetGroupEl);
      this.toolbarEl.append(toggleGroup, rightControls);
      this.bodyEl = document.createElement("div");
      this.bodyEl.className = "ll-body";
      this.collapsedEl = document.createElement("div");
      this.collapsedEl.className = "ll-collapsed-preview ll-hidden";
      this.footerEl = document.createElement("div");
      this.footerEl.className = "ll-footer-hint";
      this.containerEl.append(
        this.headerEl,
        this.exportMenuEl,
        this.toolbarEl,
        this.bodyEl,
        this.collapsedEl,
        this.footerEl
      );
      this.bindDragging();
      this.shadowRoot.addEventListener("click", () => {
        if (this.exportMenuOpen) {
          this.exportMenuOpen = false;
          this.exportMenuEl.classList.add("ll-hidden");
        }
      });
    }
    makeToggleBtn(label, onClick) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ll-toggle-btn";
      btn.textContent = label;
      btn.addEventListener("click", onClick);
      return btn;
    }
    bindDragging() {
      this.headerEl.addEventListener("pointerdown", (e) => {
        if (e.target.closest("button")) return;
        this.isDragging = true;
        this.headerEl.setPointerCapture(e.pointerId);
        const pos = this.state.prefs.position;
        this.dragOffset = {
          x: e.clientX - pos.x,
          y: e.clientY - pos.y
        };
      });
      this.headerEl.addEventListener("pointermove", (e) => {
        if (!this.isDragging) return;
        const bounds = this.boundsContainer ? this.boundsContainer.getBoundingClientRect() : { width: window.innerWidth, height: window.innerHeight };
        const cardRect = this.containerEl.getBoundingClientRect();
        const maxX = Math.max(8, bounds.width - cardRect.width - 8);
        const maxY = Math.max(8, bounds.height - cardRect.height - 8);
        const nextX = Math.max(8, Math.min(maxX, Math.round(e.clientX - this.dragOffset.x)));
        const nextY = Math.max(8, Math.min(maxY, Math.round(e.clientY - this.dragOffset.y)));
        this.containerEl.style.transform = `translate3d(${nextX}px, ${nextY}px, 0)`;
        this.state.prefs.position = { x: nextX, y: nextY };
      });
      const endDrag = (e) => {
        if (!this.isDragging) return;
        this.isDragging = false;
        try {
          this.headerEl.releasePointerCapture(e.pointerId);
        } catch {
        }
        this.callbacks.onUpdatePrefs({ position: { ...this.state.prefs.position } });
      };
      this.headerEl.addEventListener("pointerup", endDrag);
      this.headerEl.addEventListener("pointercancel", endDrag);
    }
    async handleCopy(format) {
      if (this.state.lines.length === 0) return;
      const text = exportTranscript(this.state.track, this.state.lines, format);
      try {
        await navigator.clipboard.writeText(text);
        this.callbacks.onCopySuccess?.("Transcript copied to clipboard");
      } catch {
        this.callbacks.onCopySuccess?.("Unable to access clipboard in this context");
      }
    }
    handleDownload(format) {
      if (this.state.lines.length === 0) return;
      const text = exportTranscript(this.state.track, this.state.lines, format);
      const slug = (this.state.track?.title || "lyriclens-transcript").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
      const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${slug || "lyriclens"}.${format}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1e3);
      this.callbacks.onCopySuccess?.(`Downloaded ${slug || "lyriclens"}.${format}`);
    }
    update(nextState) {
      this.state = nextState;
      const { prefs, mode, track, lines, currentTimeMs, interimText, liveStatus, isLoading, loadingLabel, error } = nextState;
      if (!this.isDragging) {
        this.containerEl.style.transform = `translate3d(${prefs.position.x}px, ${prefs.position.y}px, 0)`;
      }
      const metaParts = [];
      if (mode === "live") {
        metaParts.push(
          liveStatus === "listening" ? "Live Listening" : liveStatus === "reconnecting" ? "Reconnecting session" : liveStatus === "connecting" ? "Connecting Live API" : "Live Mode"
        );
      } else if (track?.detectedLanguage) {
        metaParts.push(track.detectedLanguage);
        if (track.pronunciationSystem) metaParts.push(track.pronunciationSystem);
      }
      this.metaEl.textContent = metaParts.join(" \xB7 ");
      this.containerEl.classList.toggle("ll-collapsed", prefs.collapsed);
      this.collapseBtn.textContent = prefs.collapsed ? "Expand" : "Collapse";
      this.toolbarEl.classList.toggle("ll-hidden", prefs.collapsed);
      this.bodyEl.classList.toggle("ll-hidden", prefs.collapsed);
      this.footerEl.classList.toggle("ll-hidden", prefs.collapsed);
      this.collapsedEl.classList.toggle("ll-hidden", !prefs.collapsed);
      this.origBtn.dataset.active = String(prefs.showOriginal);
      this.pronBtn.dataset.active = String(prefs.showPronunciation);
      this.transBtn.dataset.active = String(prefs.showTranslation);
      if (this.langSelect.value !== prefs.targetLanguage) {
        this.langSelect.value = prefs.targetLanguage;
      }
      this.offsetGroupEl.classList.toggle("ll-hidden", mode !== "lrc");
      const sec = prefs.offsetMs / 1e3;
      this.offsetValBtn.textContent = `${sec > 0 ? "+" : ""}${sec.toFixed(1)}s`;
      const activeIndex = mode === "lrc" ? findActiveLineIndex(lines, currentTimeMs, prefs.offsetMs) : lines.length - 1;
      if (prefs.collapsed) {
        this.renderCollapsedPreview(lines, activeIndex, interimText);
        return;
      }
      this.footerEl.textContent = "";
      const leftHint = document.createElement("span");
      leftHint.textContent = mode === "lrc" ? "Click any line to seek \xB7 Drag header to move" : "Real-time 16 kHz PCM transcription \xB7 Drag header to move";
      const rightHint = document.createElement("span");
      rightHint.style.fontFamily = '"JetBrains Mono", ui-monospace, monospace';
      rightHint.style.fontVariantNumeric = "tabular-nums";
      rightHint.textContent = mode === "lrc" ? `${formatTimestamp(currentTimeMs)} \xB7 ${lines.length} lines` : `${lines.length} lines captured`;
      this.footerEl.append(leftHint, rightHint);
      if (isLoading && lines.length === 0) {
        this.lastLinesSignature = `loading:${loadingLabel ?? ""}`;
        this.bodyEl.textContent = "";
        const skel = document.createElement("div");
        skel.className = "ll-skeleton";
        const label = document.createElement("div");
        label.style.fontSize = "12.5px";
        label.style.color = "#FBBF24";
        label.style.marginBottom = "4px";
        label.textContent = loadingLabel || "Annotating lyrics with Gemini...";
        skel.appendChild(label);
        for (let i = 0; i < 3; i++) {
          const row = document.createElement("div");
          row.className = "ll-skel-row";
          skel.appendChild(row);
        }
        this.bodyEl.appendChild(skel);
        return;
      }
      if (error && lines.length === 0) {
        this.lastLinesSignature = `error:${error}`;
        this.bodyEl.textContent = "";
        const errBox = document.createElement("div");
        errBox.className = "ll-error";
        errBox.textContent = error;
        this.bodyEl.appendChild(errBox);
        return;
      }
      if (lines.length === 0 && !interimText) {
        this.lastLinesSignature = "empty";
        this.bodyEl.textContent = "";
        const empty = document.createElement("div");
        empty.className = "ll-empty";
        empty.textContent = mode === "live" ? "Listening for vocals \u2014 spoken or sung lyrics will appear here in real time." : "Select a sample track or search LRCLIB to load synced multilingual lyrics.";
        this.bodyEl.appendChild(empty);
        return;
      }
      const signature = [
        mode,
        isLoading ? `busy:${loadingLabel ?? ""}` : "idle",
        error ? `err:${error}` : "ok",
        prefs.showOriginal,
        prefs.showPronunciation,
        prefs.showTranslation,
        interimText,
        lines.map((l) => `${l.id}:${l.pronunciation.length}:${l.translation.length}`).join("|")
      ].join("::");
      if (signature !== this.lastLinesSignature) {
        this.lastLinesSignature = signature;
        this.renderAllLines(
          lines,
          activeIndex,
          interimText,
          isLoading ? loadingLabel : void 0,
          !isLoading && error ? error : void 0
        );
        this.lastActiveIndex = activeIndex;
        this.scrollToActiveLine(activeIndex, Boolean(interimText));
      } else if (activeIndex !== this.lastActiveIndex) {
        this.updateActiveClasses(activeIndex);
        this.lastActiveIndex = activeIndex;
        this.scrollToActiveLine(activeIndex, Boolean(interimText));
      }
    }
    renderCollapsedPreview(lines, activeIndex, interimText) {
      this.collapsedEl.textContent = "";
      const { prefs } = this.state;
      if (interimText) {
        const txt = document.createElement("div");
        txt.className = "ll-original";
        txt.style.color = "#FBBF24";
        txt.textContent = interimText;
        this.collapsedEl.appendChild(txt);
        return;
      }
      const line = lines[activeIndex >= 0 ? activeIndex : 0];
      if (!line) {
        const idle = document.createElement("div");
        idle.className = "ll-translation";
        idle.textContent = "Ready for lyrics";
        this.collapsedEl.appendChild(idle);
        return;
      }
      if (prefs.showOriginal) {
        const orig = document.createElement("div");
        orig.className = "ll-original";
        orig.style.color = "#FBBF24";
        orig.style.fontWeight = "700";
        orig.textContent = line.original;
        this.collapsedEl.appendChild(orig);
      }
      if (prefs.showPronunciation && line.pronunciation) {
        const pron = document.createElement("div");
        pron.className = "ll-pronunciation";
        pron.textContent = line.pronunciation;
        this.collapsedEl.appendChild(pron);
      }
      if (prefs.showTranslation && line.translation) {
        const trans = document.createElement("div");
        trans.className = "ll-translation";
        trans.style.color = "#F8FAFC";
        trans.textContent = line.translation;
        this.collapsedEl.appendChild(trans);
      }
    }
    renderAllLines(lines, activeIndex, interimText, busyLabel, errorBanner) {
      const { prefs, mode } = this.state;
      this.bodyEl.textContent = "";
      if (busyLabel) {
        const banner = document.createElement("div");
        banner.style.fontSize = "12px";
        banner.style.color = "#FBBF24";
        banner.style.padding = "7px 10px";
        banner.style.marginBottom = "10px";
        banner.style.borderRadius = "8px";
        banner.style.background = "rgba(245, 158, 11, 0.1)";
        banner.style.border = "1px solid rgba(245, 158, 11, 0.25)";
        banner.textContent = busyLabel;
        this.bodyEl.appendChild(banner);
      } else if (errorBanner) {
        const banner = document.createElement("div");
        banner.style.fontSize = "12px";
        banner.style.color = "#FCA5A5";
        banner.style.padding = "7px 10px";
        banner.style.marginBottom = "10px";
        banner.style.borderRadius = "8px";
        banner.style.background = "rgba(239, 68, 68, 0.12)";
        banner.style.border = "1px solid rgba(239, 68, 68, 0.3)";
        banner.style.lineHeight = "1.45";
        banner.textContent = errorBanner;
        this.bodyEl.appendChild(banner);
      }
      lines.forEach((line, idx) => {
        const row = document.createElement("div");
        row.className = "ll-line";
        row.dataset.index = String(idx);
        if (mode === "lrc" && this.callbacks.onSeekToMs) {
          row.classList.add("ll-clickable");
          row.title = `Seek to ${formatTimestamp(line.startTimeMs)}`;
          row.addEventListener("click", () => {
            this.callbacks.onSeekToMs?.(line.startTimeMs);
          });
        }
        if (idx === activeIndex) {
          row.classList.add("ll-active");
        } else if (Math.abs(idx - activeIndex) === 1) {
          row.classList.add("ll-near");
        }
        const head = document.createElement("div");
        head.className = "ll-line-head";
        const hasVisibleAnnotated = prefs.showPronunciation && Boolean(line.pronunciation) || prefs.showTranslation && Boolean(line.translation);
        if (prefs.showOriginal || !hasVisibleAnnotated) {
          const orig = document.createElement("div");
          orig.className = "ll-original";
          if (!prefs.showOriginal && !hasVisibleAnnotated) {
            orig.style.opacity = "0.65";
          }
          orig.textContent = line.original;
          head.appendChild(orig);
        }
        const ts = document.createElement("span");
        ts.className = "ll-time-seek";
        ts.textContent = formatTimestamp(line.startTimeMs);
        head.appendChild(ts);
        row.appendChild(head);
        if (prefs.showPronunciation && line.pronunciation) {
          const pron = document.createElement("div");
          pron.className = "ll-pronunciation";
          pron.textContent = line.pronunciation;
          row.appendChild(pron);
        }
        if (prefs.showTranslation && line.translation) {
          const trans = document.createElement("div");
          trans.className = "ll-translation";
          trans.textContent = line.translation;
          row.appendChild(trans);
        }
        this.bodyEl.appendChild(row);
      });
      if (interimText) {
        const interimBox = document.createElement("div");
        interimBox.className = "ll-interim";
        const label = document.createElement("div");
        label.className = "ll-interim-label";
        label.textContent = "Listening \xB7 Interim caption";
        const text = document.createElement("div");
        text.className = "ll-interim-text";
        text.textContent = interimText;
        interimBox.append(label, text);
        this.bodyEl.appendChild(interimBox);
      }
    }
    updateActiveClasses(activeIndex) {
      const rows = this.bodyEl.querySelectorAll(".ll-line");
      rows.forEach((row, idx) => {
        row.classList.toggle("ll-active", idx === activeIndex);
        row.classList.toggle("ll-near", idx !== activeIndex && Math.abs(idx - activeIndex) === 1);
      });
    }
    scrollToActiveLine(activeIndex, hasInterim) {
      if (hasInterim) {
        this.bodyEl.scrollTop = this.bodyEl.scrollHeight;
        return;
      }
      if (activeIndex < 0) return;
      const activeEl = this.bodyEl.querySelector(`.ll-line[data-index="${activeIndex}"]`);
      if (!activeEl) return;
      const targetTop = activeEl.offsetTop - this.bodyEl.clientHeight * 0.36;
      this.bodyEl.scrollTo({
        top: Math.max(0, targetTop),
        behavior: "smooth"
      });
    }
    setVisible(visible) {
      this.hostEl.style.display = visible ? "block" : "none";
    }
    destroy() {
      this.hostEl.remove();
    }
  };

  // extension/storage.ts
  var PREFS_STORAGE_KEY = "lyriclens_overlay_prefs";
  async function getExtensionOverlayPrefs() {
    const result = await chrome.storage.local.get(PREFS_STORAGE_KEY);
    const stored = result[PREFS_STORAGE_KEY];
    return {
      ...DEFAULT_OVERLAY_PREFS,
      ...stored ?? {},
      position: {
        ...DEFAULT_OVERLAY_PREFS.position,
        ...stored?.position ?? {}
      }
    };
  }
  async function saveExtensionOverlayPrefs(partial) {
    const current = await getExtensionOverlayPrefs();
    const next = {
      ...current,
      ...partial,
      position: partial.position ? { ...partial.position } : current.position
    };
    await chrome.storage.local.set({ [PREFS_STORAGE_KEY]: next });
    return next;
  }
  async function getCachedExtensionTrack(videoId, targetLanguage) {
    const key = buildCacheKey(videoId, targetLanguage);
    const result = await chrome.storage.local.get(key);
    return result[key] ?? null;
  }
  async function saveCachedExtensionTrack(track) {
    await chrome.storage.local.set({ [track.cacheKey]: track });
  }

  // extension/content.ts
  if (!window.__LYRICLENS_CONTENT_LOADED__) {
    let getCanonicalVideoId = function() {
      try {
        const url = new URL(window.location.href);
        if (url.hostname.includes("youtube.com")) {
          const v = url.searchParams.get("v");
          if (v) return `yt:${v}`;
        }
        return `url:${url.origin}${url.pathname}`;
      } catch {
        return `url:${window.location.href}`;
      }
    }, extractPageVideoTitle = function() {
      const ytHeading = document.querySelector(
        "h1.ytd-watch-metadata yt-formatted-string, h1.title yt-formatted-string, ytmusic-player-bar .title"
      );
      if (ytHeading?.textContent?.trim()) {
        return ytHeading.textContent.trim();
      }
      return document.title.replace(/\s*-\s*YouTube$/i, "").trim();
    }, findPrimaryVideoElement = function() {
      const videos = Array.from(document.querySelectorAll("video"));
      if (videos.length === 0) return null;
      return videos.find((v) => !v.paused && v.readyState >= 2) || videos.sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0] || null;
    }, renderOverlay = function() {
      if (!overlay) return;
      const currentTimeMs = activeVideoEl ? activeVideoEl.currentTime * 1e3 : 0;
      const lines = mode === "live" ? liveLines : activeTrack?.lines ?? [];
      overlay.update({
        mode,
        track: activeTrack,
        lines,
        currentTimeMs,
        interimText: mode === "live" ? interimText : "",
        liveStatus,
        isLoading,
        loadingLabel,
        error: errorMsg,
        prefs
      });
    }, startPlaybackSyncLoop = function() {
      if (rafId) cancelAnimationFrame(rafId);
      const loop = () => {
        if (!activeVideoEl || !document.contains(activeVideoEl)) {
          activeVideoEl = findPrimaryVideoElement();
        }
        if (overlayVisible && mode === "lrc" && activeVideoEl) {
          renderOverlay();
        }
        rafId = requestAnimationFrame(loop);
      };
      rafId = requestAnimationFrame(loop);
    }, handleSpaNavigation = function() {
      if (window.location.href === currentUrl) return;
      currentUrl = window.location.href;
      activeTrack = null;
      liveLines = [];
      interimText = "";
      currentRawLrc = "";
      errorMsg = null;
      prefs = { ...prefs, offsetMs: 0 };
      activeVideoEl = findPrimaryVideoElement();
      renderOverlay();
      if (window.location.pathname === "/watch" && overlayVisible) {
        window.setTimeout(() => {
          void runModeAPipeline();
        }, 900);
      }
    };
    window.__LYRICLENS_CONTENT_LOADED__ = true;
    let overlay = null;
    let overlayVisible = true;
    let mode = "lrc";
    let prefs = { ...DEFAULT_OVERLAY_PREFS };
    let activeTrack = null;
    let liveLines = [];
    let interimText = "";
    let liveStatus = "idle";
    let isLoading = false;
    let loadingLabel = "";
    let errorMsg = null;
    let currentRawLrc = "";
    let currentUrl = window.location.href;
    let activeVideoEl = null;
    let rafId = 0;
    async function runModeAPipeline(manualTitle, manualArtist) {
      mode = "lrc";
      errorMsg = null;
      const videoId = getCanonicalVideoId();
      const rawTitle = manualTitle || extractPageVideoTitle();
      const parsedTitle = cleanVideoTitle(rawTitle);
      const trackName = parsedTitle.title || rawTitle;
      const artistName = manualArtist || parsedTitle.artist;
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
        const videoDuration = activeVideoEl && Number.isFinite(activeVideoEl.duration) ? Math.round(activeVideoEl.duration) : void 0;
        const lrcRes = await chrome.runtime.sendMessage({
          type: "LYRICLENS_LOOKUP_LRC",
          trackName,
          artistName,
          duration: videoDuration,
          query: parsedTitle.query,
          rawTitle
        });
        if (!lrcRes?.ok || !lrcRes.match?.syncedLyrics && !lrcRes.match?.plainLyrics) {
          isLoading = false;
          errorMsg = "No lyrics found on LRCLIB for this video. Open the LyricLens popup to start Live Tab Audio listening.";
          renderOverlay();
          return;
        }
        currentRawLrc = lrcRes.match.syncedLyrics || lrcRes.match.plainLyrics;
        const parsedLines = lrcRes.match.syncedLyrics ? parseLrc(lrcRes.match.syncedLyrics) : parsePlainLyricsToTimedLines(
          lrcRes.match.plainLyrics,
          lrcRes.match.duration || videoDuration || 180
        );
        loadingLabel = `Annotating ${parsedLines.length} lines with gemini-4-hydrogen...`;
        renderOverlay();
        const batchRes = await chrome.runtime.sendMessage({
          type: "LYRICLENS_ANNOTATE_BATCH",
          lines: parsedLines,
          targetLanguage: prefs.targetLanguage,
          trackTitle: lrcRes.match.trackName || trackName,
          artist: lrcRes.match.artistName || artistName
        });
        if (!batchRes?.ok || !batchRes.data) {
          throw new Error(batchRes?.error || "Gemini batch annotation failed.");
        }
        const track = {
          cacheKey: buildCacheKey(videoId, prefs.targetLanguage),
          videoId,
          title: lrcRes.match.trackName || trackName,
          artist: lrcRes.match.artistName || artistName,
          source: "lrc",
          detectedLanguage: batchRes.data.detectedLanguage,
          pronunciationSystem: batchRes.data.pronunciationSystem,
          targetLanguage: prefs.targetLanguage,
          cachedAt: Date.now(),
          lines: batchRes.data.lines.map(
            (l, i) => ({
              id: `${videoId}-${i}-${l.startTimeMs}`,
              ...l,
              isFinal: true
            })
          )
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
    async function mountOverlay() {
      prefs = await getExtensionOverlayPrefs();
      activeVideoEl = findPrimaryVideoElement();
      overlay = new ShadowLyricsOverlay(
        document.documentElement,
        {
          onUpdatePrefs: (partial) => {
            prefs = {
              ...prefs,
              ...partial,
              position: partial.position ? { ...partial.position } : prefs.position
            };
            void saveExtensionOverlayPrefs(partial);
            renderOverlay();
          },
          onTargetLanguageChange: (lang) => {
            prefs = { ...prefs, targetLanguage: lang };
            void saveExtensionOverlayPrefs({ targetLanguage: lang });
            if (mode === "lrc" && currentRawLrc) {
              void runModeAPipeline();
            } else {
              renderOverlay();
            }
          },
          onSeekToMs: (ms) => {
            const vid = activeVideoEl || findPrimaryVideoElement();
            if (vid) {
              vid.currentTime = ms / 1e3;
              renderOverlay();
            }
          },
          onClose: () => {
            overlayVisible = false;
            overlay?.setVisible(false);
          }
        },
        { positionMode: "fixed" }
      );
      renderOverlay();
      startPlaybackSyncLoop();
    }
    window.addEventListener("yt-navigate-finish", handleSpaNavigation);
    window.addEventListener("popstate", handleSpaNavigation);
    window.setInterval(handleSpaNavigation, 800);
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      switch (message?.type) {
        case "LYRICLENS_PING":
          sendResponse({ ok: true });
          return false;
        case "LYRICLENS_TOGGLE_OVERLAY":
          overlayVisible = typeof message.visible === "boolean" ? message.visible : !overlayVisible;
          overlay?.setVisible(overlayVisible);
          renderOverlay();
          sendResponse({ ok: true, visible: overlayVisible });
          return false;
        case "LYRICLENS_TRIGGER_LRC_SEARCH":
          overlayVisible = true;
          overlay?.setVisible(true);
          if (message.targetLanguage) {
            prefs = { ...prefs, targetLanguage: message.targetLanguage };
          }
          void runModeAPipeline(message.title, message.artist);
          sendResponse({ ok: true });
          return false;
        case "LYRICLENS_LIVE_STATUS":
          mode = "live";
          overlayVisible = true;
          overlay?.setVisible(true);
          liveStatus = message.status;
          errorMsg = message.error ?? null;
          if (liveStatus === "connecting") {
            liveLines = [];
            interimText = "";
          }
          renderOverlay();
          return false;
        case "LYRICLENS_LIVE_INTERIM":
          mode = "live";
          interimText = String(message.text ?? "");
          renderOverlay();
          return false;
        case "LYRICLENS_LIVE_FINAL": {
          mode = "live";
          const line = message.line;
          const idx = liveLines.findIndex((l) => l.id === line.id);
          if (idx >= 0) {
            liveLines[idx] = line;
          } else {
            liveLines.push(line);
          }
          if (message.detectedLanguage) {
            activeTrack = {
              cacheKey: "live-tab",
              videoId: getCanonicalVideoId(),
              title: extractPageVideoTitle(),
              artist: "Live Tab Capture",
              source: "live",
              detectedLanguage: message.detectedLanguage,
              pronunciationSystem: message.pronunciationSystem || "Auto",
              targetLanguage: prefs.targetLanguage,
              lines: liveLines,
              cachedAt: Date.now()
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
})();
