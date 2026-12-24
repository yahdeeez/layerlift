import { defineConfig } from 'vite';

export default defineConfig({
  // Relative base so the built app works at the site root and under /layerlift/ on GitHub Pages.
  base: './',
  server: { host: '0.0.0.0', port: 3000 },
  preview: { host: '0.0.0.0', port: 3000 },
});
