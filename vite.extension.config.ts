import fs from 'fs';
import path from 'path';
import { build as esbuild } from 'esbuild';
import { defineConfig } from 'vite';

/**
 * Dedicated Vite build configuration for the LyricLens Chrome Extension (Manifest V3).
 * Run `npm run build:extension` and load the resulting `dist-extension/` folder unpacked in chrome://extensions.
 */
const rootDir = import.meta.dirname;

export default defineConfig({
  publicDir: false,
  build: {
    outDir: 'dist-extension',
    emptyOutDir: true,
    target: 'es2022',
    minify: 'esbuild',
    rollupOptions: {
      input: {
        background: path.resolve(rootDir, 'extension/background.ts'),
        offscreen: path.resolve(rootDir, 'extension/offscreen.ts'),
        popup: path.resolve(rootDir, 'extension/popup.ts'),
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
        const outDir = path.resolve(rootDir, 'dist-extension');
        fs.mkdirSync(outDir, { recursive: true });

        // Bundle content.ts as a single self-contained IIFE so Chrome MV3 content_scripts never fail on ESM imports
        await esbuild({
          entryPoints: [path.resolve(rootDir, 'extension/content.ts')],
          bundle: true,
          minify: true,
          format: 'iife',
          target: 'es2022',
          outfile: path.join(outDir, 'content.js'),
        });

        // Copy static Manifest V3 assets, icons & AudioWorklet processor
        const copies: Array<[string, string]> = [
          ['extension/manifest.json', 'manifest.json'],
          ['extension/popup.html', 'popup.html'],
          ['extension/offscreen.html', 'offscreen.html'],
          ['extension/icons/icon16.png', 'icons/icon16.png'],
          ['extension/icons/icon32.png', 'icons/icon32.png'],
          ['extension/icons/icon48.png', 'icons/icon48.png'],
          ['extension/icons/icon128.png', 'icons/icon128.png'],
          ['public/pcm-worklet.js', 'pcm-worklet.js'],
        ];

        for (const [srcRel, destRel] of copies) {
          const src = path.resolve(rootDir, srcRel);
          if (fs.existsSync(src)) {
            const dest = path.join(outDir, destRel);
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            fs.copyFileSync(src, dest);
          }
        }
      },
    },
  ],
});
