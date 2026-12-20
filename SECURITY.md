# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in LyricLens (for example, API key exposure, XSS in the overlay renderer, unsafe message handling in the Chrome extension, or server-side proxy abuse), please **do not** open a public issue with exploit details.

Instead:
1. Use GitHub's **Private Vulnerability Reporting** ("Report a vulnerability" under the repository's **Security** tab), or contact the repository maintainer directly.
2. Include a clear description of the issue, steps to reproduce, and potential impact.

We will acknowledge reports promptly and work on a fix before public disclosure.

## Security Practices in LyricLens

- **Web Studio**: `GEMINI_API_KEY` is read strictly server-side from environment variables (`process.env.GEMINI_API_KEY`) and is never bundled into client assets.
- **Chrome Extension**: Runs with Manifest V3 least-privilege permissions (`activeTab`, `storage`, `tabCapture`, `offscreen`, `scripting`), stores the user's Gemini API key locally in `chrome.storage.local`, and isolates overlay UI inside a Shadow DOM using safe DOM APIs (`textContent`) rather than untrusted HTML injection.
