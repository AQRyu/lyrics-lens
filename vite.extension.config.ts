import fs from 'fs';
import path from 'path';
import { build as esbuild } from 'esbuild';
import { defineConfig } from 'vite';

/**
 * Dedicated Vite build configuration for the LyricLens Chrome Extension (Manifest V3).
 * Run `npm run build:extension` and load the resulting `dist-extension/` folder unpacked in chrome://extensions.
 */
export default defineConfig({
  publicDir: false,
  build: {
    outDir: 'dist-extension',
    emptyOutDir: true,
    target: 'es2022',
    minify: false,
    rollupOptions: {
      input: {
        background: path.resolve(__dirname, 'extension/background.ts'),
        offscreen: path.resolve(__dirname, 'extension/offscreen.ts'),
        popup: path.resolve(__dirname, 'extension/popup.ts'),
      },
      output: {
        entryFileNames: '[name].js',
        chunkFileNames: 'chunks/[name]-[hash].js',
        format: 'es',
      },
    },
  },
  plugins: [
    {
      name: 'lyriclens-mv3-finalize',
      async closeBundle() {
        const outDir = path.resolve(__dirname, 'dist-extension');
        fs.mkdirSync(outDir, { recursive: true });

        // Bundle content.ts as a single self-contained IIFE so Chrome MV3 content_scripts never fail on ESM imports
        await esbuild({
          entryPoints: [path.resolve(__dirname, 'extension/content.ts')],
          bundle: true,
          format: 'iife',
          target: 'es2022',
          outfile: path.join(outDir, 'content.js'),
        });

        // Copy static Manifest V3 assets & AudioWorklet processor
        const copies: Array<[string, string]> = [
          ['extension/manifest.json', 'manifest.json'],
          ['extension/popup.html', 'popup.html'],
          ['extension/offscreen.html', 'offscreen.html'],
          ['public/pcm-worklet.js', 'pcm-worklet.js'],
        ];

        for (const [srcRel, destName] of copies) {
          const src = path.resolve(__dirname, srcRel);
          if (fs.existsSync(src)) {
            fs.copyFileSync(src, path.join(outDir, destName));
          }
        }
      },
    },
  ],
});
