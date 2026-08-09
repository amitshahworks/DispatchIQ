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
});
