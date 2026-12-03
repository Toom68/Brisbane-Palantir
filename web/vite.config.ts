import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// API_TARGET lets dev point the /api proxy at another backend (e.g. API_TARGET=http://localhost:8807).
const target = process.env.API_TARGET ?? 'http://localhost:8787';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { '/api': target },
  },
  preview: {
    proxy: { '/api': target },
  },
  build: {
    // maplibre-gl alone is ~1 MB minified; it is split into its own long-cacheable chunk.
    chunkSizeWarningLimit: 1200,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'maplibre', test: /node_modules[\\/]maplibre-gl/ },
            { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
          ],
        },
      },
    },
  },
});
