import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

let shellDir: string;

export default defineConfig({
  base: './',
  // A fresh build id changes service-worker.js even when only app.js/styles.css
  // changed under their stable, human-readable names. That is what makes the
  // browser install the new shell instead of keeping yesterday's app.js.
  define: {
    __LIFELOG_BUILD_ID__: JSON.stringify(Date.now().toString(36))
  },
  plugins: [
    react(),
    {
      name: 'lifelog-shell-directory',
      configResolved(config) {
        shellDir = resolve(config.root, config.build.outDir);
      }
    },
    VitePWA({
      registerType: 'autoUpdate',
      // Registered explicitly in src/main.tsx. This removes the generated
      // one-line registerSW.js file from the deploy folder.
      injectRegister: null,
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'service-worker.js',
      injectManifest: {
        manifestTransforms: [entries => ({
          manifest: entries.map(entry => ({
            ...entry,
            integrity: 'sha256-' + createHash('sha256')
              .update(readFileSync(resolve(shellDir, entry.url))).digest('base64')
          })),
          warnings: []
        })],
        globPatterns: ['**/*.{js,css,html,ico,png,svg,webmanifest}']
      },
      manifest: {
        name: '此刻 · Lifelog',
        short_name: '此刻',
        description: '忠实记下每个截止、此刻与开始。离线优先的个人 Lifelog。',
        lang: 'zh-CN',
        start_url: './',
        scope: './',
        display: 'standalone',
        orientation: 'portrait-primary',
        background_color: '#f3eee4',
        theme_color: '#f3eee4',
        categories: ['lifestyle', 'productivity'],
        icons: [
          {
            src: 'icon-192.png',
            sizes: '192x192',
            type: 'image/png'
          },
          {
            src: 'icon-512.png',
            sizes: '512x512',
            type: 'image/png'
          },
          {
            src: 'icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable'
          }
        ]
      }
    })
  ],
  build: {
    target: 'es2022',
    sourcemap: false,
    // `site/` is the single deployable directory. It is uploaded as-is.
    outDir: 'site',
    emptyOutDir: true,
    // GitHub's web uploader often drops nested folders. Keep every deployable file
    // at the site root so a single "select all files" is enough.
    assetsDir: '.',
    rollupOptions: {
      output: {
        // Readable, stable names instead of hashes. The service worker removes
        // old copies when its build revision changes, so stale bundles cannot
        // survive an update.
        entryFileNames: 'app.js',
        chunkFileNames: 'chunk-[name].js',
        assetFileNames: (assetInfo) =>
          assetInfo.name?.endsWith('.css') ? 'styles.css' : assetInfo.name ?? 'asset'
      }
    }
  }
});
