# Third-Party Notices, Credits & Legal Disclaimers

LyricLens is built on the work of many open-source authors, font designers, and public services. This document credits all direct dependencies, typography, external services, and outlines copyright and trademark boundaries.

---

## 1. Open-Source Software Credits

All direct dependencies used by LyricLens are distributed under permissive OSI-approved licenses:

### Runtime Dependencies

| Package | License | Author / Organization | Source |
| :--- | :--- | :--- | :--- |
| **@google/genai** | Apache-2.0 | Google LLC | https://github.com/googleapis/js-genai |
| **react** & **react-dom** | MIT | Meta Platforms, Inc. and affiliates | https://github.com/facebook/react |
| **express** | MIT | TJ Holowaychuk & Express.js Contributors | https://github.com/expressjs/express |
| **pinyin-pro** | MIT | zh-lx | https://github.com/zh-lx/pinyin-pro |
| **lucide-react** | ISC | Lucide Contributors (Eric Fennis et al.) | https://github.com/lucide-icons/lucide |
| **ws** | MIT | Einar Otto Stangvik & ws Contributors | https://github.com/websockets/ws |
| **dotenv** | BSD-2-Clause | Scott Motte (motdotla) | https://github.com/motdotla/dotenv |
| **tailwindcss** & **@tailwindcss/vite** | MIT | Tailwind Labs, Inc. | https://github.com/tailwindlabs/tailwindcss |
| **vite** & **@vitejs/plugin-react** | MIT | Evan You & Vite Contributors | https://github.com/vitejs/vite |
| **@types/chrome**, **@types/express**, **@types/node**, **@types/react**, **@types/react-dom**, **@types/ws** | MIT | DefinitelyTyped Contributors | https://github.com/DefinitelyTyped/DefinitelyTyped |

### Development & Build Dependencies

| Package | License | Author / Organization | Source |
| :--- | :--- | :--- | :--- |
| **typescript** | Apache-2.0 | Microsoft Corporation | https://github.com/microsoft/TypeScript |
| **esbuild** | MIT | Evan Wallace | https://github.com/evanw/esbuild |
| **tsx** | MIT | Hiroki Osame (privatenumber) | https://github.com/privatenumber/tsx |
| **vitest** | MIT | Anthony Fu, Vladimir Sheremet & Vitest Contributors | https://github.com/vitest-dev/vitest |
| **autoprefixer** | MIT | Andrey Sitnik | https://github.com/postcss/autoprefixer |

*(Full license texts for every transitive dependency are included in `node_modules/<package>/LICENSE` upon installation.)*

---

## 2. Typography Credits

The Web Studio loads the following open-source typefaces via Google Fonts under the **SIL Open Font License 1.1 (OFL-1.1)**:

- **DM Sans** — Colophon Foundry, Jonny Pinhorn, Indian Type Foundry
- **Plus Jakarta Sans** — Tokotype
- **JetBrains Mono** — JetBrains s.r.o.

---

## 3. External APIs & Data Sources

LyricLens does **not** bundle, host, or redistribute any third-party lyrics databases. All external lookups occur on demand at runtime using the user's own session and API credentials:

- **LRCLIB** (`https://lrclib.net`) — Open-source synced lyrics API created by [tranxuanthang](https://github.com/tranxuanthang/lrclib) (MIT License). LyricLens identifies itself via a descriptive `User-Agent` header in accordance with LRCLIB guidelines.
- **Google Gemini API** (`https://ai.google.dev`) — Used with the user's own Bring-Your-Own-Key (`GEMINI_API_KEY`) for multilingual pronunciation, translation, word breakdown, live audio transcription, and multimodal video transcription. Use is governed by the [Google Gemini API Terms of Service](https://ai.google.dev/gemini-api/terms).
- **YouTube IFrame Player API & oEmbed** — Used in the Web Studio strictly via YouTube's official embed player and official oEmbed endpoint to retrieve public video metadata in compliance with YouTube's embed guidelines (no HTML page scraping).
- **Optional Opt-In Regional Lyrics Providers (Kugou / NetEase Cloud Music)** — Disabled by default (**Privacy: LRCLIB only** is enabled by default). Only queried if a user explicitly opts in via settings when LRCLIB lacks a native-language CJK match; users are responsible for ensuring their usage complies with each provider's Terms of Service and applicable local laws.

---

## 4. Lyrics Copyright & Sample Content

- **Commercial Song Lyrics**: All song lyrics fetched, displayed, translated, or transcribed at runtime remain the exclusive copyright and intellectual property of their respective songwriters, music publishers, and rights holders. LyricLens is intended solely for personal language learning, study, and accessibility. Cached annotations are stored strictly locally on the user's device (`localStorage` / `chrome.storage.local`) and are never uploaded or redistributed.
- **Bundled Demo Tracks**: The three built-in preview tracks in `src/shared/sampleTracks.ts` (*Moonlight Over Taipei*, *Last Train to Shimokitazawa*, and *Amber Dusk in Seongsu*) contain 100% original demo lyrics and browser-synthesized Web Audio chords created specifically for this project. No copyrighted commercial lyrics or recordings are included in this repository.

---

## 5. Trademark & Non-Affiliation Disclaimer

**YouTube**, **YouTube Music**, **Chrome**, and **Gemini** are trademarks of Google LLC. **Spotify** is a trademark of Spotify AB. **SoundCloud** is a trademark of SoundCloud Global Limited & Co. KG. **Vimeo**, **Bilibili**, **Kugou**, and **NetEase Cloud Music** are trademarks of their respective owners.

LyricLens is an independent open-source project and is **not** affiliated with, endorsed by, sponsored by, or officially connected with any of the companies, platforms, record labels, or music publishers mentioned above.
