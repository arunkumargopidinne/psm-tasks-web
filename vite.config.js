import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'client',
  plugins: [react()],
  build: { outDir: '../dist', emptyOutDir: true },
  server: {
    port: 5173,
    host: true, // reachable from your phone on the same Wi-Fi
    proxy: { '/api': 'http://localhost:3000' },
  },
});
