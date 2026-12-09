// apps/web/vite.config.js

/**
 * @file vite.config.js
 * @description Vite configuration for the DispatchIQ web application.
 *
 * React fast refresh and JSX transformation are provided by the official
 * React plugin. Tailwind CSS is integrated through the Tailwind Vite plugin
 * so utility classes can be compiled directly from application source files.
 */

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      '/api/v1': {
        target: 'http://localhost:3000',
        changeOrigin: true,
      },
      '/health': {
        target: 'http://localhost:3000',
        changeOrigin: true,
      },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.js'],
  },
});
