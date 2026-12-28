import { useRef } from 'react';
import { Copy, Download, Play, Trash2, Upload } from 'lucide-react';
import type { AnnotatedLine, AnnotatedTrack } from '../shared/types.ts';
import {
  exportTranscript,
  formatTimestamp,
  type ExportFormat,
} from '../shared/lrcParser.ts';

interface TranscriptCacheViewProps {
  activeTrack: AnnotatedTrack | null;
  lines: AnnotatedLine[];
  cachedTracks: AnnotatedTrack[];
  onSeekAndPreview: (ms: number) => void;
  onLoadCachedTrack: (track: AnnotatedTrack) => void;
  onDeleteCachedTrack: (cacheKey: string) => void;
  onClearAllCache: () => void;
  onExportBackup: () => void;
  onImportBackup: (jsonText: string) => void;
  onNotify: (msg: string) => void;
}

export function TranscriptCacheView({
  activeTrack,
  lines,
  cachedTracks,
  onSeekAndPreview,
  onLoadCachedTrack,
  onDeleteCachedTrack,
  onClearAllCache,
  onExportBackup,
  onImportBackup,
  onNotify,
}: TranscriptCacheViewProps) {
  const backupInputRef = useRef<HTMLInputElement | null>(null);
  const handleCopy = async (format: ExportFormat) => {
    if (lines.length === 0) return;
    const text = exportTranscript(activeTrack, lines, format);
    try {
      await navigator.clipboard.writeText(text);
      onNotify(`Copied ${format.toUpperCase()} transcript to clipboard`);
    } catch {
      onNotify('Clipboard access was blocked by the browser');
    }
  };

  const handleDownload = (format: ExportFormat) => {
    if (lines.length === 0) return;
    const text = exportTranscript(activeTrack, lines, format);
    const slug = (activeTrack?.title || 'lyriclens-transcript')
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
    onNotify(`Exported ${slug || 'lyriclens'}.${format}`);
  };

  return (
    <div className="flex flex-col gap-8">
      {/* Active Annotated Transcript Table */}
      <section className="rounded-xl border border-white/[0.08] bg-[#11141B]">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.08] px-5 py-4">
          <div>
            <h2 className="font-display text-base font-semibold text-white">
              {activeTrack ? activeTrack.title : 'Active Transcript'}
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              {activeTrack
                ? `${activeTrack.artist || 'Unknown Artist'} · ${activeTrack.detectedLanguage} (${activeTrack.pronunciationSystem}) → ${activeTrack.targetLanguage} · ${lines.length} lines`
                : 'Load a track or capture live vocals to inspect and export annotated lyrics.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={lines.length === 0}
              onClick={() => void handleCopy('txt')}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-3 text-xs font-medium text-slate-200 transition-colors hover:bg-white/[0.09] disabled:opacity-40 whitespace-nowrap"
            >
              <Copy className="h-3.5 w-3.5" />
              Copy Text
            </button>
            <button
              type="button"
              disabled={lines.length === 0}
              onClick={() => handleDownload('md')}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-3 text-xs font-medium text-slate-200 transition-colors hover:bg-white/[0.09] disabled:opacity-40 whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              Export .md
            </button>
            <button
              type="button"
              disabled={lines.length === 0}
              onClick={() => handleDownload('lrc')}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 text-xs font-semibold text-[#0B0D11] transition-colors hover:bg-amber-400 disabled:opacity-40 whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              Export Synced .lrc
            </button>
          </div>
        </div>

        {lines.length === 0 ? (
          <div className="px-6 py-12 text-center text-sm text-slate-400">
            No lyric lines loaded yet. Play one of the sample sessions or search LRCLIB from Studio
            Preview.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-white/[0.07] text-xs text-slate-400">
                  <th className="w-24 px-5 py-3 font-medium">Time</th>
                  <th className="px-4 py-3 font-medium">Original</th>
                  <th className="px-4 py-3 font-medium">Pronunciation</th>
                  <th className="px-4 py-3 font-medium">Translation</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {lines.map((line) => (
                  <tr
                    key={line.id}
                    onClick={() => onSeekAndPreview(line.startTimeMs)}
                    className="cursor-pointer transition-colors hover:bg-white/[0.03]"
                  >
                    <td className="px-5 py-3 font-mono text-xs tabular-nums text-amber-400/90">
                      <span className="inline-flex items-center gap-1.5">
                        <Play className="h-3 w-3 opacity-60" />
                        {formatTimestamp(line.startTimeMs, true)}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-medium text-slate-100">{line.original}</td>
                    <td className="px-4 py-3 text-slate-300">{line.pronunciation || '—'}</td>
                    <td className="px-4 py-3 text-slate-300">{line.translation || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Local Storage Cache Explorer */}
      <section className="rounded-xl border border-white/[0.08] bg-[#11141B]">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.08] px-5 py-4">
          <div>
            <h2 className="font-display text-base font-semibold text-white">
              Cached Song Annotations
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Stored locally by video ID and target language to prevent redundant Gemini API calls
              ({cachedTracks.length} cached)
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onExportBackup}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-3 text-xs font-medium text-slate-200 transition-colors hover:bg-white/[0.09] whitespace-nowrap"
            >
              <Download className="h-3.5 w-3.5" />
              Export JSON Backup
            </button>
            <button
              type="button"
              onClick={() => {
                if (backupInputRef.current) {
                  backupInputRef.current.value = '';
                  backupInputRef.current.click();
                }
              }}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-3 text-xs font-medium text-slate-200 transition-colors hover:bg-white/[0.09] whitespace-nowrap"
            >
              <Upload className="h-3.5 w-3.5" />
              Import JSON Backup
            </button>
            <input
              ref={backupInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                void file.text().then((text) => onImportBackup(text));
              }}
            />
            {cachedTracks.length > 0 && (
              <button
                type="button"
                onClick={onClearAllCache}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-red-500/30 bg-red-500/10 px-3 text-xs font-medium text-red-200 transition-colors hover:bg-red-500/20 whitespace-nowrap"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Clear All Cache
              </button>
            )}
          </div>
        </div>

        {cachedTracks.length === 0 ? (
          <div className="px-6 py-10 text-center text-sm text-slate-400">
            Cache is empty. Once Gemini annotates a song, it is saved here automatically for instant
            replay.
          </div>
        ) : (
          <div className="divide-y divide-white/[0.06]">
            {cachedTracks.map((item) => (
              <div
                key={item.cacheKey}
                className="flex flex-wrap items-center justify-between gap-4 px-5 py-3.5"
              >
                <div className="min-w-0">
                  <div className="flex items-baseline gap-2.5">
                    <span className="truncate text-sm font-semibold text-slate-100">
                      {item.title}
                    </span>
                    <span className="text-xs text-slate-400">
                      {item.detectedLanguage} → {item.targetLanguage}
                    </span>
                  </div>
                  <div className="mt-0.5 text-xs text-slate-400">
                    {item.artist || 'Unknown Artist'} · {item.pronunciationSystem} ·{' '}
                    <span className="font-mono tabular-nums">{item.lines.length} lines</span> ·{' '}
                    Saved {new Date(item.cachedAt).toLocaleTimeString()}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onLoadCachedTrack(item)}
                    className="inline-flex h-8 items-center rounded-md border border-white/10 bg-white/[0.04] px-3 text-xs font-medium text-slate-200 transition-colors hover:border-amber-500/50 hover:text-amber-300 whitespace-nowrap"
                  >
                    Load into Overlay
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteCachedTrack(item.cacheKey)}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-white/10 bg-white/[0.03] text-slate-400 transition-colors hover:border-red-500/40 hover:text-red-300"
                    aria-label={`Delete cached track ${item.title}`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
