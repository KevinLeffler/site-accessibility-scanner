import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The web app. Relative base so the built site works from any folder or sub-path.
export default defineConfig({
  base: './',
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 1200 },
});
