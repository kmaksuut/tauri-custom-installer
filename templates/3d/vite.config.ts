import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  server: {
    port: 1421,
    strictPort: true,
    watch: {
      ignored: [
        '**/src-tauri/**',
        '**/.tci/**',
        '**/.payload_staging/**',
        /[\\/]src-tauri(?:[\\/]|$)/,
        /[\\/]\.tci(?:[\\/]|$)/,
        /[\\/]\.payload_staging(?:[\\/]|$)/,
      ],
    },
  },
  envPrefix: ['VITE_', 'TAURI_'],
});
