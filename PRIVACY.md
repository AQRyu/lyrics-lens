# Privacy Policy — LyricLens

**Last updated:** December 2026

LyricLens is a local-first open-source web studio and Chrome extension designed for personal language learning and accessibility. We do not operate a developer-owned analytics server, user database, or tracking service.

## 1. Data Stored Locally on Your Device

LyricLens stores the following data strictly on your own device (`localStorage` in Web Studio and `chrome.storage.local` in the Chrome extension):

- **Your Gemini API Key (Chrome Extension only)**: Stored locally in `chrome.storage.local` so the extension can call the Gemini API directly on your behalf. It is never transmitted to any developer server and is excluded from exported JSON backups.
- **Cached Lyrics & Display Preferences**: Song titles, synced lines, pronunciations, translations, timing offsets, and visual settings so previously loaded songs replay instantly without extra API calls.

You can export, import, or permanently wipe your locally saved songs and settings at any time from the extension popup (**More Tools & Privacy → Wipe**) or Web Studio (**Saved Lyrics → Clear All Cache**).

## 2. External Requests Triggered by Your Actions

When you load a song, request translations, look up a word, or start live audio capture, LyricLens communicates directly with third-party services:

- **Google Gemini API (`generativelanguage.googleapis.com`)**: Receives lyric text, clicked words, YouTube video links (when you trigger AI video transcription), or short rolling tab-audio clips (only while you explicitly run Live Tab Audio capture). Governed by the [Google Gemini API Terms](https://ai.google.dev/gemini-api/terms).
- **LRCLIB (`lrclib.net`)**: Default open-source lyrics provider; receives song title/artist search queries and track durations to look up synced `.lrc` lyrics.
- **Optional Opt-In Regional Lyrics Providers (`mobiles.kugou.com`, `krcs.kugou.com`, `lyrics.kugou.com`, `music.163.com`)**: **Disabled by default** (**Privacy: LRCLIB only** is ON by default). In the Chrome extension, these domains use `optional_host_permissions` and are only requested from Chrome if you explicitly turn off **Privacy: LRCLIB only** in settings (and revoked if you turn it back on).
- **YouTube (`youtube.com` / `youtube-nocookie.com`)**: Used solely via YouTube's official IFrame Player API and official oEmbed endpoint to embed videos and read public video titles when previewing a link in Web Studio (no watch-page HTML scraping).

## 3. Permissions Used by the Chrome Extension

- `activeTab` & `scripting`: Injects the floating Shadow DOM lyrics overlay into the active supported media tab when requested.
- `storage`: Saves your API key, preferences, and cached songs locally in `chrome.storage.local`.
- `tabCapture` & `offscreen`: Captures audio **only** from the active browser tab when you explicitly click **Start Listening** (never accesses your microphone), while routing playback untouched back to your speakers.
- `host_permissions` (`lrclib.net`, `generativelanguage.googleapis.com`) & `optional_host_permissions` (opt-in regional providers): Only the default LRCLIB and Gemini API endpoints are requested at install time; optional regional providers require explicit opt-in permission.

## 4. Telemetry & Selling Data

LyricLens collects **zero** telemetry, crash analytics, browsing history, or advertising identifiers, and never sells or shares user data.
