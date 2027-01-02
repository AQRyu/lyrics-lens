# LyricLens

**LyricLens** is an open-source synced multilingual lyrics Web Studio and Chrome Manifest V3 extension designed for language learners and music lovers. It pairs time-synced lyrics with pronunciation guides (tone-marked Pinyin, Cantonese Jyutping, Hepburn Romaji, Korean Revised Romanization, and more) and translations in a floating Shadow DOM overlay.

---

## Features

- **Open-Source Synced Lyrics (Privacy-First Default)**: Queries [LRCLIB](https://lrclib.net) exclusively by default (**Privacy: LRCLIB only** is ON by default), with duration-aware matching and optional opt-in regional CJK fallbacks in settings.
- **Automatic AI Video Transcription Fallback**: When a song is missing from lyrics databases or is detected as a custom cover, choir arrangement, mashup, or remix, LyricLens can automatically transcribe the YouTube video into time-synced multilingual lines (and detect purely instrumental tracks).
- **3-Layer Floating Overlay (Shadow DOM)**: Displays Original + Pronunciation + Translation in a draggable, resizable floating card or single-line subtitle bar across YouTube, YouTube Music, Spotify Web, SoundCloud, Vimeo, and Bilibili.
- **Instant Local Pinyin & Cantonese Jyutping Preservation**: Uses [`pinyin-pro`](https://github.com/zh-lx/pinyin-pro) for instant offline Mandarin Pinyin while preserving Cantonese Jyutping from AI annotations.
- **Interactive Learning & Practice Tools**: Click any word for a contextual meaning/pronunciation breakdown, seek playback by clicking any lyric row, loop a tricky line or A–B section at slower speed (`0.6x`–`1.0x`), fix offset or gradual drift (**Match now** / **Fix drift** / **Tap along**), and export `.lrc` / `.md` / `.txt`.
- **Live Tab Audio Mode**: Optional real-time audio transcription via Chrome `tabCapture` + Offscreen AudioWorklet when no text lyrics exist.
- **Local-First & Bring Your Own Key (BYOK)**: All API calls use your own Gemini API key, and annotated songs are cached locally in your browser (`localStorage` in Web Studio, `chrome.storage.local` in the extension) for instant zero-API replays.

---

## Project Structure

```text
.
├── server.ts                  # Express backend & Vite dev middleware for Web Studio
├── src/
│   ├── App.tsx                # Web Studio React application
│   ├── components/            # Studio views, inspector, embed player, extension guide
│   ├── services/              # API client & localStorage cache
│   └── shared/                # Shared overlay renderer, LRC parser/matcher, schemas
├── extension/                 # Chrome Manifest V3 extension source
│   ├── manifest.json          # MV3 manifest
│   ├── background.ts          # Service worker (lyrics lookup, Gemini API, tabCapture)
│   ├── content.ts             # Floating Shadow DOM overlay & YouTube/Spotify sync
│   ├── offscreen.ts           # Offscreen AudioWorklet for Live Tab Capture
│   └── popup.html / popup.ts  # Extension popup & local BYOK API key settings
├── public/pcm-worklet.js      # AudioWorklet PCM processor
├── LICENSE                    # MIT License
├── PRIVACY.md                 # Privacy policy & Chrome extension permissions disclosure
└── THIRD_PARTY_NOTICES.md     # Full dependency, font, API & trademark credits
```

---

## Quick Start

### Prerequisites

- Node.js 22.6+ (required for `npm start`, or Node.js 20+ when running `npm run dev` via `tsx`) and npm (or Bun)
- A [Google Gemini API key](https://aistudio.google.com/apikey)

### 1. Run the Web Studio Locally

```bash
# Install dependencies
npm install

# Configure environment variables
cp .env.example .env
# Edit .env and set GEMINI_API_KEY="your_api_key_here"

# Start the development server on http://localhost:3000
npm run dev
```

Build for production:

```bash
npm run build
npm run lint
```

### 2. Build & Load the Chrome Extension (Manifest V3)

```bash
npm run build:extension
```

1. Open `chrome://extensions` in Chrome (or any Chromium browser).
2. Enable **Developer mode** in the top-right corner.
3. Click **Load unpacked** and select the generated `dist-extension/` folder.
4. Click the **LyricLens** toolbar icon and save your Gemini API key locally.
5. Open a song on YouTube, YouTube Music, Spotify Web, or SoundCloud and refresh the tab.

---

## Privacy & API Keys

- **No telemetry or external tracking**: LyricLens does not send analytics or user listening history to any developer-owned backend.
- **Web Studio (Local / Self-Hosted)**: Your `GEMINI_API_KEY` stays server-side in `.env` and is never exposed to browser code. Because Web Studio does not include user login, run it locally or place it behind authentication before exposing it on the public internet so others cannot spend your API quota.
- **Chrome Extension**: Your API key is stored locally in `chrome.storage.local` and sent directly from the extension service worker to Google's official Gemini API endpoint (`generativelanguage.googleapis.com`).
- **Never commit `.env` or API keys**. See [`PRIVACY.md`](./PRIVACY.md) for full details on local storage, optional providers, and Chrome extension permissions.

---

## Credits & Acknowledgments

LyricLens stands on the shoulders of open-source projects and public APIs:

- **[LRCLIB](https://lrclib.net)** by [tranxuanthang](https://github.com/tranxuanthang/lrclib) — Open-source synced lyrics API (MIT)
- **[pinyin-pro](https://github.com/zh-lx/pinyin-pro)** by zh-lx — Fast tone-marked Mandarin Pinyin conversion (MIT)
- **[@google/genai](https://github.com/googleapis/js-genai)** — Official Google Gen AI JavaScript/TypeScript SDK (Apache-2.0)
- **[React](https://react.dev)**, **[Vite](https://vite.dev)**, **[Tailwind CSS](https://tailwindcss.com)**, **[Express](https://expressjs.com)**, **[Lucide Icons](https://lucide.dev)**, **[esbuild](https://esbuild.github.io)**, and **[TypeScript](https://www.typescriptlang.org)**
- **Fonts**: DM Sans, Plus Jakarta Sans, and JetBrains Mono via Google Fonts (SIL OFL 1.1)

For the complete list of dependencies, licenses, and legal notices, see [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md).

---

## Legal & Copyright Disclaimer

- **Lyrics Copyright**: Song lyrics retrieved or transcribed at runtime belong to their respective songwriters, publishers, and rights holders. LyricLens does not bundle or redistribute copyrighted commercial lyrics and is intended for personal language study and accessibility.
- **No Affiliation**: LyricLens is an independent open-source project and is not affiliated with, endorsed by, or sponsored by YouTube, Google, Spotify, SoundCloud, Vimeo, Bilibili, Kugou, or NetEase.
- **Terms of Service**: Users are responsible for complying with the Terms of Service of the Gemini API and any media or lyrics platforms they access.

---

## Contributing

Contributions are welcome! Please read [`CONTRIBUTING.md`](./CONTRIBUTING.md) and our [`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md) before opening an issue or pull request. To report a security issue, see [`SECURITY.md`](./SECURITY.md).

## License

Released under the [MIT License](./LICENSE).
