import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  base: './',
  plugins: [VitePWA({
    registerType: 'autoUpdate',
    manifest: {
      name: 'Shopping List Pal',
      short_name: 'List Pal',
      description: 'A shared checklist for your weekly grocery shop.',
      start_url: './',
      scope: './',
      display: 'standalone',
      theme_color: '#153e32',
      background_color: '#f5f4ed',
      icons: [192, 512].map(size => ({
        src: `icon-${size}.png`,
        sizes: `${size}x${size}`,
        type: 'image/png',
        purpose: 'any maskable',
      })),
    },
    workbox: {
      globPatterns: ['**/*.{html,js,css,svg,png,webmanifest}'],
      navigateFallback: 'index.html',
    },
  })],
});
