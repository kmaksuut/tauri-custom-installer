import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [svelte()],
  clearScreen: false,
  server: {
    port: 1423,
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
});
