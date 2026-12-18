import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { alphaTab } from '@coderline/alphatab-vite';
import { VitePWA } from 'vite-plugin-pwa';
import { handleSoundFontProxy } from './soundfontProxy.mjs';

function soundfontDevProxy(): Plugin {
  return {
    name: 'soundfont-dev-proxy',
    configureServer(server) {
      server.middlewares.use('/api/soundfont-proxy', (req, res) => {
        handleSoundFontProxy(req, res);
      });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [
    react(),
    alphaTab(),
    soundfontDevProxy(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg', 'apple-touch-icon.png', 'pwa-192.png', 'pwa-512.png'],
      manifest: {
        name: 'PianoBoard · 五线谱 × alphaTex',
        short_name: 'PianoBoard',
        description: '移动端五线谱与 alphaTex 双向同步学习软件',
        theme_color: '#FBF8F1',
        background_color: '#FBF8F1',
        display: 'standalone',
        orientation: 'any',
        start_url: './',
        scope: './',
        icons: [
          {
            src: 'pwa-192.png',
            sizes: '192x192',
            type: 'image/png',
          },
          {
            src: 'pwa-512.png',
            sizes: '512x512',
            type: 'image/png',
          },
          {
            src: 'pwa-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
        globPatterns: ['**/*.{js,css,html,svg,png,woff2,woff,otf,ttf,sf2}'],
        globIgnores: ['**/sonivox.sf3', '**/musescore-piano.sf3'],
        navigateFallback: 'index.html',
        navigateFallbackDenylist: [/^\/api\//],
      },
    }),
  ],
  server: {
    host: true,
    port: 5173,
  },
});
