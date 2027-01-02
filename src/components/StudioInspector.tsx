import { useRef, useState } from 'react';
import {
  AudioLines,
  ChevronDown,
  Copy,
  FileAudio,
  Loader2,
  MonitorSpeaker,
  Radio,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Square,
  Terminal,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  TARGET_LANGUAGES,
  type AnnotatedTrack,
  type LiveDebugLogEntry,
  type LiveSessionState,
  type LrclibTrack,
  type PipelineMode,
} from '../shared/types.ts';
import { ANNOTATION_MODELS } from '../shared/geminiSchemas.ts';
import type { LiveAudioInputSource } from '../services/liveAudioBridge.ts';
import { cleanVideoTitle, formatTimestamp } from '../shared/lrcParser.ts';

interface StudioInspectorProps {
  mode: PipelineMode;
  onModeChange: (mode: PipelineMode) => void;
  titleInput: string;
  onTitleInputChange: (val: string) => void;
  artistInput: string;
  onArtistInputChange: (val: string) => void;
  targetLanguage: string;
  onTargetLanguageChange: (lang: string) => void;
  modelPreference: string;
  onModelPreferenceChange: (model: string) => void;
  autoFetchNewSongs: boolean;
  onAutoFetchNewSongsChange: (enabled: boolean) => void;
  lrclibOnly: boolean;
  onLrclibOnlyChange: (enabled: boolean) => void;
  isSearchingLrc: boolean;
  isAnnotating: boolean;
  lrcResults: LrclibTrack[];
  activeTrack: AnnotatedTrack | null;
  wasFromCache: boolean;
  errorMessage: string | null;
  liveState: LiveSessionState;
  liveSource: LiveAudioInputSource;
  audioLevel: number;
  onLiveSourceChange: (src: LiveAudioInputSource) => void;
  onSearchLrclib: () => void;
  onSelectLrclibTrack: (track: LrclibTrack) => void;
  onApplyCustomLrc: (lrcText: string) => void;
  onReannotateCurrent: () => void;
  onUploadLocalMedia: (file: File) => void;
  onStartLive: () => void;
  onStopLive: () => void;
  debugLogs?: LiveDebugLogEntry[];
  showLogs?: boolean;
  onToggleLogs?: () => void;
  onClearDebugLogs?: () => void;
}

export function StudioInspector({
  mode,
  onModeChange,
  titleInput,
  onTitleInputChange,
  artistInput,
  onArtistInputChange,
  targetLanguage,
  onTargetLanguageChange,
  modelPreference,
  onModelPreferenceChange,
  autoFetchNewSongs,
  onAutoFetchNewSongsChange,
  lrclibOnly,
  onLrclibOnlyChange,
  isSearchingLrc,
  isAnnotating,
  lrcResults,
  activeTrack,
  wasFromCache,
  errorMessage,
  liveState,
  liveSource,
  audioLevel,
  onLiveSourceChange,
  onSearchLrclib,
  onSelectLrclibTrack,
  onApplyCustomLrc,
  onReannotateCurrent,
  onUploadLocalMedia,
  onStartLive,
  onStopLive,
  debugLogs = [],
  showLogs = false,
  onToggleLogs,
  onClearDebugLogs,
}: StudioInspectorProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showCustomLrc, setShowCustomLrc] = useState(false);
  const [customLrcDraft, setCustomLrcDraft] = useState('');
  const [copiedLogs, setCopiedLogs] = useState(false);

  const parsedPreview = cleanVideoTitle(
    artistInput ? `${artistInput} - ${titleInput}` : titleInput
  );

  const isLiveActive =
    liveState.status === 'listening' ||
    liveState.status === 'connecting' ||
    liveState.status === 'reconnecting';

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      onUploadLocalMedia(file);
    }
    e.target.value = '';
  };

  return (
    <aside className="flex flex-col rounded-xl border border-white/[0.08] bg-[#11141B]">
      {/* Mode Switch + Everyday Translation Target */}
      <div className="flex flex-col gap-3.5 border-b border-white/[0.08] p-4">
        <div className="grid grid-cols-2 gap-1 rounded-lg border border-white/[0.08] bg-[#0B0D11] p-1">
          <button
            type="button"
            onClick={() => onModeChange('lrc')}
            className={`flex h-9 items-center justify-center gap-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
              mode === 'lrc'
                ? 'bg-[#1D222E] text-amber-400'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Search className="h-3.5 w-3.5" />
            Lyrics
          </button>
          <button
            type="button"
            onClick={() => onModeChange('live')}
            className={`flex h-9 items-center justify-center gap-2 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
              mode === 'live'
                ? 'bg-[#1D222E] text-amber-400'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Radio className="h-3.5 w-3.5" />
            Live Audio
          </button>
        </div>

        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-slate-400">Translate lyrics to</span>
          <select
            value={targetLanguage}
            onChange={(e) => onTargetLanguageChange(e.target.value)}
            className="h-9 rounded-lg border border-white/10 bg-[#0B0D11] px-2.5 text-xs font-medium text-slate-100 focus:border-amber-500/60 focus:outline-none"
          >
            {TARGET_LANGUAGES.map((lang) => (
              <option key={lang} value={lang}>
                {lang}
              </option>
            ))}
          </select>
        </label>
      </div>

      {/* Primary Everyday Area: Lyrics Search OR Live Audio */}
      {mode === 'lrc' ? (
        <div className="flex flex-1 flex-col gap-4 p-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              onSearchLrclib();
            }}
            className="flex flex-col gap-2.5"
          >
            <div className="flex items-baseline justify-between">
              <label htmlFor="ll-title-input" className="text-xs font-medium text-slate-300">
                Find song lyrics
              </label>
              <span className="text-[11px] text-slate-500">
                {lrclibOnly ? 'LRCLIB only' : 'Multi-source'}
              </span>
            </div>

            <input
              id="ll-title-input"
              type="text"
              value={titleInput}
              onChange={(e) => onTitleInputChange(e.target.value)}
              placeholder="e.g. Jay Chou - 告白氣球"
              className="h-9 w-full rounded-lg border border-white/10 bg-[#0B0D11] px-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-amber-500/60 focus:outline-none"
            />

            <div className="flex gap-2">
              <input
                type="text"
                value={artistInput}
                onChange={(e) => onArtistInputChange(e.target.value)}
                placeholder="Artist (optional)"
                className="h-9 flex-1 rounded-lg border border-white/10 bg-[#0B0D11] px-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-amber-500/60 focus:outline-none"
              />
              <button
                type="submit"
                disabled={isSearchingLrc || !titleInput.trim()}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 text-xs font-semibold text-[#0B0D11] transition-colors hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {isSearchingLrc ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Search className="h-3.5 w-3.5" />
                )}
                Find Lyrics
              </button>
            </div>

            {titleInput.trim() && parsedPreview.query !== titleInput.trim() && (
              <p className="text-[11px] text-slate-500">
                Searching: <span className="text-slate-300">{parsedPreview.query}</span>
              </p>
            )}
          </form>

          {/* Search Matches */}
          {lrcResults.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-slate-400">
                Matches ({lrcResults.length})
              </span>
              <div className="flex max-h-44 flex-col divide-y divide-white/[0.06] overflow-y-auto rounded-lg border border-white/[0.08] bg-[#0B0D11]">
                {lrcResults.map((item) => {
                  const providerLabel =
                    item.provider === 'kugou'
                      ? 'Kugou'
                      : item.provider === 'netease'
                        ? 'NetEase'
                        : 'LRCLIB';
                  return (
                    <button
                      key={`${item.provider || 'lrclib'}-${item.id}`}
                      type="button"
                      disabled={isAnnotating || (!item.syncedLyrics && !item.plainLyrics)}
                      onClick={() => onSelectLrclibTrack(item)}
                      className="flex items-center justify-between gap-3 px-3 py-2.5 text-left transition-colors hover:bg-white/[0.05] disabled:opacity-45"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-xs font-medium text-slate-100">
                          {item.trackName}
                        </p>
                        <p className="truncate text-[11px] text-slate-400">
                          {item.artistName}
                          {' · '}
                          {providerLabel}
                          {item.syncedLyrics ? ' · Synced' : ' · Plain'}
                        </p>
                      </div>
                      {item.duration ? (
                        <span className="shrink-0 font-mono text-[11px] tabular-nums text-slate-400">
                          {formatTimestamp(item.duration * 1000)}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Compact Current Track Summary */}
          <div className="flex flex-col gap-2.5 border-t border-white/[0.08] pt-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-300">Now Loaded</span>
              <button
                type="button"
                disabled={isAnnotating || !activeTrack}
                onClick={onReannotateCurrent}
                className="inline-flex h-7 items-center gap-1.5 rounded-md border border-white/10 bg-white/[0.03] px-2.5 text-[11.5px] font-medium text-slate-200 transition-colors hover:bg-white/[0.08] disabled:opacity-45 whitespace-nowrap"
              >
                {isAnnotating ? (
                  <Loader2 className="h-3 w-3 animate-spin text-amber-400" />
                ) : (
                  <RefreshCw className="h-3 w-3 text-amber-400" />
                )}
                Refresh
              </button>
            </div>

            {activeTrack ? (
              <div className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
                <div>
                  <div className="text-[11px] text-slate-500">Language</div>
                  <div className="mt-0.5 font-medium text-slate-200">
                    {activeTrack.detectedLanguage}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Pronunciation</div>
                  <div className="mt-0.5 font-medium text-slate-200">
                    {activeTrack.pronunciationSystem}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Lines</div>
                  <div className="mt-0.5 font-mono tabular-nums text-slate-200">
                    {activeTrack.lines.length}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Source</div>
                  <div className="mt-0.5 text-slate-200">
                    {activeTrack.provider === 'kugou'
                      ? 'Kugou'
                      : activeTrack.provider === 'netease'
                        ? 'NetEase'
                        : 'LRCLIB'}
                    {' · '}
                    {wasFromCache ? 'Saved' : 'Fresh'}
                  </div>
                </div>
              </div>
            ) : (
              <p className="text-xs leading-relaxed text-slate-400">
                Pick a sample song, paste a YouTube link, or search a title above to load synced
                lyrics.
              </p>
            )}
          </div>
        </div>
      ) : (
        /* Live Audio Listening */
        <div className="flex flex-1 flex-col gap-4 p-4">
          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium text-slate-300">Audio source</span>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                disabled={isLiveActive}
                onClick={() => onLiveSourceChange('tab-audio')}
                className={`flex h-9 items-center justify-center gap-1.5 rounded-lg border px-2 text-xs font-medium transition-colors disabled:opacity-50 whitespace-nowrap ${
                  liveSource === 'tab-audio'
                    ? 'border-amber-500/60 bg-amber-500/10 text-amber-300'
                    : 'border-white/10 bg-[#0B0D11] text-slate-300 hover:border-white/20'
                }`}
              >
                <MonitorSpeaker className="h-3.5 w-3.5 shrink-0" />
                Tab Audio
              </button>
              <button
                type="button"
                disabled={isLiveActive}
                onClick={() => onLiveSourceChange('media-element')}
                className={`flex h-9 items-center justify-center gap-1.5 rounded-lg border px-2 text-xs font-medium transition-colors disabled:opacity-50 whitespace-nowrap ${
                  liveSource === 'media-element'
                    ? 'border-amber-500/60 bg-amber-500/10 text-amber-300'
                    : 'border-white/10 bg-[#0B0D11] text-slate-300 hover:border-white/20'
                }`}
              >
                <FileAudio className="h-3.5 w-3.5 shrink-0" />
                Local File
              </button>
            </div>
            <p className="text-[11.5px] leading-relaxed text-slate-400">
              {liveSource === 'tab-audio'
                ? 'Listens directly to browser tab audio (never your microphone). Select a music tab and check "Share tab audio".'
                : 'Listens to an uploaded audio or video file while keeping playback audible.'}
            </p>
          </div>

          <button
            type="button"
            onClick={isLiveActive ? onStopLive : onStartLive}
            className={`inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg text-sm font-semibold transition-colors ${
              isLiveActive
                ? 'border border-red-500/40 bg-red-500/15 text-red-200 hover:bg-red-500/25'
                : 'bg-amber-500 text-[#0B0D11] hover:bg-amber-400'
            }`}
          >
            {isLiveActive ? (
              <>
                <Square className="h-4 w-4" />
                Stop Listening
              </>
            ) : (
              <>
                <AudioLines className="h-4 w-4" />
                Start Live Listening
              </>
            )}
          </button>

          <div className="flex flex-col gap-2.5 border-t border-white/[0.08] pt-3.5">
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-400">Status</span>
              <span className="font-medium text-slate-100 capitalize">
                {liveState.status === 'listening'
                  ? 'Listening'
                  : liveState.status === 'reconnecting'
                    ? `Retrying (${liveState.reconnectCount})`
                    : liveState.status}
              </span>
            </div>

            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span>Input level</span>
                <span className="font-mono tabular-nums">{Math.round(audioLevel * 100)}%</span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                <div
                  className="h-full rounded-full bg-amber-400 transition-[width] duration-75"
                  style={{ width: `${Math.min(100, Math.round(audioLevel * 100))}%` }}
                />
              </div>
            </div>
          </div>

          {liveState.interimText && (
            <div className="border-t border-white/[0.08] pt-3">
              <div className="text-[11px] font-medium text-amber-300">Hearing now</div>
              <p className="mt-1 text-xs leading-relaxed text-slate-100">{liveState.interimText}</p>
            </div>
          )}
        </div>
      )}

      {/* Progressive Disclosure: Settings & Advanced Tools */}
      <div className="border-t border-white/[0.08]">
        <button
          type="button"
          onClick={() => setShowAdvanced((prev) => !prev)}
          aria-expanded={showAdvanced}
          className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-medium text-slate-400 transition-colors hover:text-slate-100"
        >
          <span className="inline-flex items-center gap-2">
            <SlidersHorizontal className="h-3.5 w-3.5 text-slate-400" />
            Settings &amp; Advanced
          </span>
          <ChevronDown
            className={`h-4 w-4 transition-transform duration-150 ${
              showAdvanced ? 'rotate-180 text-amber-400' : ''
            }`}
          />
        </button>

        {showAdvanced && (
          <div className="flex flex-col gap-3.5 border-t border-white/[0.06] px-4 py-3.5">
            {/* Local Media Upload */}
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-xs font-medium text-slate-200">Local Audio / Video</div>
                <div className="text-[11px] text-slate-500">Test overlay on your own file</div>
              </div>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-3 text-xs font-medium text-slate-200 transition-colors hover:border-amber-500/40 hover:bg-white/[0.07] whitespace-nowrap shrink-0"
              >
                <Upload className="h-3.5 w-3.5 text-amber-400" />
                Upload
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="audio/*,video/*"
                onChange={handleFileChange}
                className="hidden"
              />
            </div>

            {/* AI Model Preference */}
            <label className="flex flex-col gap-1.5 border-t border-white/[0.06] pt-3">
              <div className="flex items-baseline justify-between">
                <span className="text-xs font-medium text-slate-300">AI Model</span>
                {activeTrack?.usedModel && (
                  <span className="font-mono text-[10.5px] text-amber-300">
                    {activeTrack.usedModel}
                  </span>
                )}
              </div>
              <select
                value={modelPreference}
                onChange={(e) => onModelPreferenceChange(e.target.value)}
                className="h-9 rounded-lg border border-white/10 bg-[#0B0D11] px-2.5 text-xs font-medium text-slate-100 focus:border-amber-500/60 focus:outline-none"
              >
                <option value="auto">Auto (Fastest + Failover)</option>
                {ANNOTATION_MODELS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label} · {m.badge}
                  </option>
                ))}
              </select>
            </label>

            {/* Auto-load Playlist Songs */}
            <div className="flex items-center justify-between gap-3 border-t border-white/[0.06] pt-3">
              <div className="min-w-0">
                <div className="text-xs font-medium text-slate-200">Auto-load playlist songs</div>
                <div className="text-[11px] text-slate-500">
                  {autoFetchNewSongs
                    ? 'Fetches new songs automatically & saves them'
                    : 'Saved songs load automatically; new songs wait'}
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={autoFetchNewSongs}
                onClick={() => onAutoFetchNewSongsChange(!autoFetchNewSongs)}
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                  autoFetchNewSongs ? 'bg-amber-500' : 'bg-white/15'
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 transform rounded-full bg-[#0B0D11] transition-transform ${
                    autoFetchNewSongs ? 'translate-x-4.5' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            {/* Privacy: LRCLIB only */}
            <div className="flex items-center justify-between gap-3 border-t border-white/[0.06] pt-3">
              <div className="min-w-0">
                <div className="text-xs font-medium text-slate-200">Privacy: LRCLIB only</div>
                <div className="text-[11px] text-slate-500">
                  Skip Kugou &amp; NetEase lyric servers
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={lrclibOnly}
                onClick={() => onLrclibOnlyChange(!lrclibOnly)}
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                  lrclibOnly ? 'bg-amber-500' : 'bg-white/15'
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 transform rounded-full bg-[#0B0D11] transition-transform ${
                    lrclibOnly ? 'translate-x-4.5' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            {/* Custom LRC Paste (Synced mode only) */}
            {mode === 'lrc' && (
              <div className="border-t border-white/[0.06] pt-3">
                <button
                  type="button"
                  onClick={() => setShowCustomLrc((prev) => !prev)}
                  className="text-xs font-medium text-slate-400 transition-colors hover:text-amber-400"
                >
                  {showCustomLrc ? 'Hide custom .lrc editor' : 'Paste custom .lrc lyrics'}
                </button>

                {showCustomLrc && (
                  <div className="mt-2.5 flex flex-col gap-2">
                    <textarea
                      rows={5}
                      value={customLrcDraft}
                      onChange={(e) => setCustomLrcDraft(e.target.value)}
                      placeholder="[00:02.00] Paste timestamped .lrc lines here..."
                      className="w-full rounded-lg border border-white/10 bg-[#0B0D11] p-2.5 font-mono text-[11.5px] text-slate-200 placeholder:text-slate-500 focus:border-amber-500/60 focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={isAnnotating || !customLrcDraft.trim()}
                      onClick={() => {
                        onApplyCustomLrc(customLrcDraft);
                        setShowCustomLrc(false);
                      }}
                      className="inline-flex h-8 items-center justify-center rounded-lg bg-amber-500/20 px-3 text-xs font-semibold text-amber-300 transition-colors hover:bg-amber-500/30 disabled:opacity-45"
                    >
                      Apply Custom Lyrics
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Opt-In Diagnostic Logs Toggle */}
            {onToggleLogs && (
              <div className="flex items-center justify-between gap-3 border-t border-white/[0.06] pt-3">
                <div className="flex items-center gap-2 min-w-0">
                  <Terminal className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-200">Diagnostic Logs</div>
                    <div className="text-[11px] text-slate-500">
                      Show lookup and audio timing events
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={showLogs}
                  onClick={onToggleLogs}
                  className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                    showLogs ? 'bg-amber-500' : 'bg-white/15'
                  }`}
                >
                  <span
                    className={`inline-block h-3.5 w-3.5 transform rounded-full bg-[#0B0D11] transition-transform ${
                      showLogs ? 'translate-x-4.5' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Live Logs Console (shown whenever opted in, even if Advanced is collapsed) */}
      {onToggleLogs && showLogs && (
        <div className="border-t border-white/[0.08] p-4">
          <div className="flex flex-col overflow-hidden rounded-lg border border-white/[0.08] bg-[#07090D]">
            <div className="flex items-center justify-between border-b border-white/[0.06] px-2.5 py-1.5 text-[11px] text-slate-400">
              <span className="font-mono tabular-nums">Logs · {debugLogs.length} events</span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    const text = debugLogs
                      .map((e) => {
                        const t = new Date(e.ts).toTimeString().slice(0, 8);
                        return `[${t}] [${e.stage.toUpperCase()}] ${e.message}${e.detail ? ` — ${e.detail}` : ''}`;
                      })
                      .join('\n');
                    void navigator.clipboard?.writeText(text).then(() => {
                      setCopiedLogs(true);
                      window.setTimeout(() => setCopiedLogs(false), 1600);
                    });
                  }}
                  disabled={debugLogs.length === 0}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] text-slate-300 hover:bg-white/10 disabled:opacity-40"
                >
                  <Copy className="h-3 w-3" />
                  {copiedLogs ? 'Copied' : 'Copy'}
                </button>
                <button
                  type="button"
                  onClick={onClearDebugLogs}
                  disabled={debugLogs.length === 0}
                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] text-slate-300 hover:bg-white/10 disabled:opacity-40"
                >
                  <Trash2 className="h-3 w-3" />
                  Clear
                </button>
              </div>
            </div>

            <div className="max-h-48 overflow-y-auto p-2 font-mono text-[11px] leading-relaxed">
              {debugLogs.length === 0 ? (
                <p className="py-3 text-center text-slate-500">
                  Waiting for lyrics lookup or live audio events...
                </p>
              ) : (
                debugLogs.map((entry) => {
                  const timeStr = new Date(entry.ts).toTimeString().slice(0, 8);
                  const colorClass =
                    entry.level === 'error'
                      ? 'text-red-300'
                      : entry.level === 'warn'
                        ? 'text-amber-300'
                        : entry.level === 'success'
                          ? 'text-emerald-300'
                          : 'text-slate-300';
                  return (
                    <div key={entry.id} className="mb-1 break-words">
                      <span className="text-slate-500">{timeStr}</span>{' '}
                      <span className="text-amber-400/90 uppercase">[{entry.stage}]</span>{' '}
                      <span className={colorClass}>{entry.message}</span>
                      {entry.detail && (
                        <div className="pl-4 text-[10.5px] text-slate-500">{entry.detail}</div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* Error Display */}
      {errorMessage && (
        <div className="mx-4 mb-4 rounded-lg border border-red-500/35 bg-red-500/10 px-3.5 py-2.5 text-xs leading-relaxed text-red-200">
          {errorMessage}
        </div>
      )}
    </aside>
  );
}
