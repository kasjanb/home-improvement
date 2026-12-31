import { defineConfig, loadEnv } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

function isPublicClientKey(key = '') {
  if (key.startsWith('sb_publishable_')) return true;
  const parts = key.split('.');
  if (parts.length !== 3 || !parts.every(part => /^[\w-]+$/.test(part))) return false;
  try {
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return claims?.role === 'anon';
  } catch (error) {
    if (error instanceof SyntaxError) return false;
    throw error;
  }
}

export default defineConfig(({ mode }) => {
  const { VITE_SUPABASE_URL: url, VITE_SUPABASE_PUBLISHABLE_KEY: key } = loadEnv(mode, process.cwd(), 'VITE_');
  if ((url || key) && (!url?.startsWith('https://') || !isPublicClientKey(key))) {
    throw new Error('Set an HTTPS Supabase project URL and a publishable or legacy anon public key. Never use a secret or service-role key.');
  }

  return {
    base: './',
    plugins: [VitePWA({
      registerType: 'autoUpdate',
      manifest: {
        name: 'To Do',
        short_name: 'To Do',
        description: 'Household and personal to-do lists with due dates and a history of what got done.',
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
  };
});
