import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const API = `http://127.0.0.1:${process.env.PACE_PORT ?? 5317}`;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: API, changeOrigin: true },
      '/health': { target: API, changeOrigin: true },
      // The window is let in through the server's `/launch` (its address is printed when the server starts with PACE_DEV).
      '/launch': { target: API, changeOrigin: true },
      // Downloaded assets (models, samples) are served by the app's own server, never fetched from the internet.
      '/models': { target: API, changeOrigin: true },
    },
  },
  build: { outDir: 'dist', sourcemap: false, chunkSizeWarningLimit: 1500 },
});
