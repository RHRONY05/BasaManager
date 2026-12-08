/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

const proxyTarget = process.env.API_PROXY_TARGET ?? 'http://localhost:4000';
const proxy = {
  '/api': {
    target: proxyTarget,
    changeOrigin: true,
  },
  '/socket.io': {
    target: proxyTarget,
    ws: true,
  },
};

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      injectRegister: 'auto',
      registerType: 'autoUpdate',
      manifest: {
        name: 'BasaManager',
        short_name: 'BasaManager',
        theme_color: '#0b5a61',
        background_color: '#f5f3ee',
        display: 'standalone',
        start_url: '/',
        scope: '/',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      includeAssets: ['icons/apple-touch-icon.png'],
    }),
  ],
  server: {
    port: Number(process.env.WEB_PORT) || 5173,
    proxy,
  },
  preview: {
    port: Number(process.env.E2E_WEB_PORT) || 4173,
    proxy,
  },
  build: {
    sourcemap: 'hidden',
    rollupOptions: {
      output: {
        entryFileNames: 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash].[ext]',
        // The lazily loaded Sentry SDK gets a stable chunk name, so check-chunks.mjs gives it its own budget by name.
        manualChunks: (id: string) => (/[\\/]node_modules[\\/]@sentry[\\/]/.test(id) ? 'sentry' : undefined),
      },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    globals: true,
  },
});
