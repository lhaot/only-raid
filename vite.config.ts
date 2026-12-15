import { fileURLToPath } from 'node:url';
import { Server } from 'node:http';
import { defineConfig } from 'vite';
import { summerThreeBridgePlugin } from './.summer/bridge/plugin';
import { attachRooms } from './server/rooms';

// Configured for standalone summer.games webzip hosting:
// - relative base (`./`) ensures zero root-relative (`/assets/...`) URLs
// - zero COOP/COEP headers (never requires crossOriginIsolated / SharedArrayBuffer)
export default defineConfig({
  base: './',
  plugins: [summerThreeBridgePlugin(), {
    name: 'only-raid-rooms',
    configureServer(server) { if (server.httpServer instanceof Server) attachRooms(server.httpServer); },
    configurePreviewServer(server) { if (server.httpServer instanceof Server) attachRooms(server.httpServer); },
  }],
  resolve: {
    alias: {
      '@summer/bridge': fileURLToPath(new URL('./.summer/bridge/client.ts', import.meta.url)),
    },
  },
  server: {
    host: '127.0.0.1',
    strictPort: true,
    headers: {},
  },
  preview: {
    host: '127.0.0.1',
    headers: {},
  },
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    target: 'es2022',
    sourcemap: false,
  },
});
