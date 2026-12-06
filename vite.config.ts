import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  server: { host: '127.0.0.1', port: 5190, strictPort: false },
  preview: { host: '127.0.0.1', port: 4190 },
  worker: { format: 'es' },
  build: {
    sourcemap: true,
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      output: {
        // three.js core and its example modules change rarely: their own long-cached chunks,
        // downloaded in parallel with the game code
        manualChunks(id) {
          if (id.includes('node_modules/three/examples')) return 'three-extras';
          if (id.includes('node_modules/three')) return 'three';
          return undefined;
        },
      },
    },
  },
});
