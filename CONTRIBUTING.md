# Contributing to LyricLens

Thank you for considering contributing to **LyricLens**! Every bug report, feature suggestion, documentation improvement, and pull request helps make language learning through music better for everyone.

## Code of Conduct

This project adheres to our [Code of Conduct](./CODE_OF_CONDUCT.md). By participating, you agree to uphold a welcoming, respectful, and harassment-free community.

## Getting Started

1. Fork the repository and create a new branch from `main`:
   ```bash
   git checkout -b feat/your-feature-name
   ```
2. Install dependencies:
   ```bash
   npm install
   ```
3. Copy `.env.example` to `.env` and add your own `GEMINI_API_KEY` for local testing.
4. Run the Web Studio locally:
   ```bash
   npm run dev
   ```
5. If you modify files in `extension/` or `src/shared/`, rebuild the Chrome extension bundle to verify parity:
   ```bash
   npm run build:extension
   ```

## Before Submitting a Pull Request

Please verify all checks pass:

```bash
npm run lint
npm run build
npm run build:extension
```

### Guidelines

- **Respect copyrights & licenses**:
  - Do **not** commit copyrighted commercial song lyrics, audio files, or proprietary assets. Demo/test fixtures must use original or public-domain content.
  - Only add third-party packages with OSI-approved licenses compatible with the MIT License, and update [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md) when adding new direct dependencies.
- **Never commit secrets**: Never commit `.env` files, API keys, OAuth credentials, or personal screenshots.
- **Keep Web Studio & Chrome Extension in sync**: Shared logic belongs in `src/shared/` so improvements benefit both surfaces.
- **Keep PRs focused**: Describe what changed, why it was needed, and how you tested it.

## License Agreement

By contributing to LyricLens, you agree that your contributions will be licensed under the repository's [MIT License](./LICENSE).
