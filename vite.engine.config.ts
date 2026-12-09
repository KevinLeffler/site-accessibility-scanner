import { defineConfig } from 'vite';

// The checker that runs inside scanned pages: one self-contained script, dist/engine.js.
export default defineConfig({
  define: { 'process.env.NODE_ENV': '"production"' },
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    copyPublicDir: false,
    chunkSizeWarningLimit: 1200,
    lib: {
      entry: 'src/engine/index.ts',
      name: 'SiteScannerEngine',
      formats: ['iife'],
      fileName: () => 'engine.js',
    },
  },
});
