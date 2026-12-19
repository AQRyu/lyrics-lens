import { Check, Copy, Layers, ShieldCheck, Terminal, Waves } from 'lucide-react';
import { useState } from 'react';

interface ExtensionGuideViewProps {
  onNotify: (msg: string) => void;
}

const BUILD_COMMAND = 'npm install && npm run build:extension';

export function ExtensionGuideView({ onNotify }: ExtensionGuideViewProps) {
  const [copied, setCopied] = useState(false);

  const handleCopyCommand = async () => {
    try {
      await navigator.clipboard.writeText(BUILD_COMMAND);
      setCopied(true);
      onNotify('Build command copied to clipboard');
      setTimeout(() => setCopied(false), 1800);
    } catch {
      onNotify('Unable to access clipboard');
    }
  };

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      {/* Left 7 Cols: Build & Load Unpacked Guide */}
      <div className="flex flex-col gap-6 lg:col-span-7">
        <section className="rounded-xl border border-white/[0.08] bg-[#11141B] p-6">
          <h2 className="font-display text-lg font-semibold text-white">
            Export & Load Unpacked in Chrome (Manifest V3)
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-slate-300">
            This repository ships with a complete Manifest V3 extension under{' '}
            <code className="font-mono text-amber-300">/extension</code> and a dedicated Vite
            extension build configuration. Export the project, compile the extension bundle, and
            load it directly in Chrome.
          </p>

          <div className="mt-5 flex items-center justify-between gap-3 rounded-lg border border-white/10 bg-[#0B0D11] px-4 py-3">
            <div className="flex items-center gap-2.5 overflow-x-auto">
              <Terminal className="h-4 w-4 shrink-0 text-amber-400" />
              <code className="font-mono text-xs text-slate-100 whitespace-nowrap">
                {BUILD_COMMAND}
              </code>
            </div>
            <button
              type="button"
              onClick={() => void handleCopyCommand()}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-white/10 bg-white/[0.05] px-3 text-xs font-medium text-slate-200 transition-colors hover:bg-white/[0.1] whitespace-nowrap shrink-0"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-amber-400" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>

          <ol className="mt-6 flex flex-col gap-4 text-sm text-slate-300">
            <li className="flex gap-3">
              <span className="font-mono text-xs font-semibold text-amber-400 pt-0.5">01.</span>
              <div>
                <div className="font-medium text-slate-100">Build the Manifest V3 bundle</div>
                <p className="mt-0.5 text-xs text-slate-400">
                  Running <code className="font-mono text-slate-200">npm run build:extension</code>{' '}
                  bundles <code className="font-mono text-slate-200">background.js</code>,{' '}
                  <code className="font-mono text-slate-200">content.js</code>,{' '}
                  <code className="font-mono text-slate-200">offscreen.js</code>,{' '}
                  <code className="font-mono text-slate-200">popup.html</code>,{' '}
                  <code className="font-mono text-slate-200">pcm-worklet.js</code>, and{' '}
                  <code className="font-mono text-slate-200">manifest.json</code> into{' '}
                  <code className="font-mono text-amber-300">dist-extension/</code>.
                </p>
              </div>
            </li>

            <li className="flex gap-3">
              <span className="font-mono text-xs font-semibold text-amber-400 pt-0.5">02.</span>
              <div>
                <div className="font-medium text-slate-100">Load unpacked in Chrome</div>
                <p className="mt-0.5 text-xs text-slate-400">
                  Open <code className="font-mono text-slate-200">chrome://extensions</code>, enable{' '}
                  <strong className="font-medium text-slate-200">Developer mode</strong>, click{' '}
                  <strong className="font-medium text-slate-200">Load unpacked</strong>, and select
                  the generated <code className="font-mono text-amber-300">dist-extension</code>{' '}
                  folder.
                </p>
              </div>
            </li>

            <li className="flex gap-3">
              <span className="font-mono text-xs font-semibold text-amber-400 pt-0.5">03.</span>
              <div>
                <div className="font-medium text-slate-100">
                  Configure your Gemini API key in the Extension Popup
                </div>
                <p className="mt-0.5 text-xs text-slate-400">
                  Click the LyricLens toolbar icon on YouTube or any music video tab to store your
                  Gemini API key locally in{' '}
                  <code className="font-mono text-slate-200">chrome.storage.local</code>, pick your
                  translation language, and toggle Synced LRC or Live Tab Audio capture.
                </p>
              </div>
            </li>
          </ol>
        </section>

        {/* Architecture Highlights */}
        <section className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div className="rounded-xl border border-white/[0.08] bg-[#11141B] p-4">
            <Layers className="h-4 w-4 text-amber-400" />
            <h3 className="mt-3 font-display text-sm font-semibold text-slate-100">
              Shadow DOM + SPA Reset
            </h3>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
              Injected via an isolated <code className="font-mono text-slate-300">ShadowRoot</code>{' '}
              and listens to <code className="font-mono text-slate-300">yt-navigate-finish</code>{' '}
              plus URL polling to cleanly reset when switching YouTube tracks.
            </p>
          </div>

          <div className="rounded-xl border border-white/[0.08] bg-[#11141B] p-4">
            <Waves className="h-4 w-4 text-amber-400" />
            <h3 className="mt-3 font-display text-sm font-semibold text-slate-100">
              Zero-Mute Tab Capture
            </h3>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
              <code className="font-mono text-slate-300">offscreen.ts</code> immediately reconnects{' '}
              <code className="font-mono text-slate-300">MediaStreamAudioSourceNode</code> back to{' '}
              <code className="font-mono text-slate-300">audioContext.destination</code> while
              streaming 16 kHz PCM via <code className="font-mono text-slate-300">AudioWorkletNode</code>.
            </p>
          </div>

          <div className="rounded-xl border border-white/[0.08] bg-[#11141B] p-4">
            <ShieldCheck className="h-4 w-4 text-amber-400" />
            <h3 className="mt-3 font-display text-sm font-semibold text-slate-100">
              Local Storage & Cache
            </h3>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
              No hardcoded credentials. Keys and processed song JSON stay inside{' '}
              <code className="font-mono text-slate-300">chrome.storage.local</code> keyed by video
              URL/ID and target language.
            </p>
          </div>
        </section>
      </div>

      {/* Right 5 Cols: Manifest Permissions & File Matrix */}
      <div className="flex flex-col gap-6 lg:col-span-5">
        <section className="rounded-xl border border-white/[0.08] bg-[#11141B] p-6">
          <h3 className="font-display text-sm font-semibold text-white">
            Manifest V3 Configuration
          </h3>
          <p className="mt-1 text-xs text-slate-400">
            Declared permissions and model bindings shipped in{' '}
            <code className="font-mono text-slate-300">/extension/manifest.json</code>
          </p>

          <dl className="mt-5 divide-y divide-white/[0.06] text-xs">
            <div className="flex items-start justify-between gap-4 py-3">
              <dt className="text-slate-400">Permissions</dt>
              <dd className="text-right font-mono text-slate-200">
                activeTab, tabCapture, offscreen, storage, scripting
              </dd>
            </div>
            <div className="flex items-start justify-between gap-4 py-3">
              <dt className="text-slate-400">Batch & Line Models</dt>
              <dd className="text-right font-mono text-amber-300">
                gemini-3.5-flash-lite · gemini-helium · gemini-4-hydrogen
              </dd>
            </div>
            <div className="flex items-start justify-between gap-4 py-3">
              <dt className="text-slate-400">Live Audio Model</dt>
              <dd className="text-right font-mono text-amber-300">gemini-3.5-transcribe-live</dd>
            </div>
            <div className="flex items-start justify-between gap-4 py-3">
              <dt className="text-slate-400">Audio Stream Format</dt>
              <dd className="text-right font-mono text-slate-200">16 kHz mono 16-bit PCM</dd>
            </div>
            <div className="flex items-start justify-between gap-4 py-3">
              <dt className="text-slate-400">Session Rollover</dt>
              <dd className="text-right font-mono tabular-nums text-slate-200">
                9m 15s auto-reconnect
              </dd>
            </div>
            <div className="flex items-start justify-between gap-4 py-3">
              <dt className="text-slate-400">Host Permissions</dt>
              <dd className="text-right font-mono text-slate-200">
                lrclib.net, generativelanguage.googleapis.com
              </dd>
            </div>
          </dl>
        </section>

        <section className="rounded-xl border border-white/[0.08] bg-[#11141B] p-6">
          <h3 className="font-display text-sm font-semibold text-white">
            Extension Runtime Modules
          </h3>
          <ul className="mt-4 flex flex-col divide-y divide-white/[0.06] text-xs">
            <li className="py-2.5">
              <span className="font-mono text-amber-300">background.ts</span>
              <span className="ml-2 text-slate-400">
                Calls <code className="font-mono text-slate-300">tabCapture.getMediaStreamId</code>,
                provisions offscreen document, relays live transcripts to active tab.
              </span>
            </li>
            <li className="py-2.5">
              <span className="font-mono text-amber-300">offscreen.ts</span>
              <span className="ml-2 text-slate-400">
                Captures tab stream, restores speaker output, runs{' '}
                <code className="font-mono text-slate-300">AudioWorkletNode</code>, streams to Live
                API, annotates finalized lines with 2-line context.
              </span>
            </li>
            <li className="py-2.5">
              <span className="font-mono text-amber-300">content.ts</span>
              <span className="ml-2 text-slate-400">
                Injects Shadow DOM overlay, binds <code className="font-mono text-slate-300">HTMLVideoElement</code>{' '}
                clock & click-to-seek, handles YouTube SPA switches.
              </span>
            </li>
            <li className="py-2.5">
              <span className="font-mono text-amber-300">popup.html / popup.ts</span>
              <span className="ml-2 text-slate-400">
                Manages <code className="font-mono text-slate-300">chrome.storage.local</code> API
                key, target language, Mode A manual lookup, and Mode B Live toggle.
              </span>
            </li>
          </ul>
        </section>
      </div>
    </div>
  );
}
