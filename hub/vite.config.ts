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

// Addresses the apps had before Home Hub. Each keeps a redirect page and a service worker that retires the old install.
const legacyApps = ['shopping-list-pal', 'todo'];

export default defineConfig(({ mode }) => {
  const { VITE_SUPABASE_URL: url, VITE_SUPABASE_PUBLISHABLE_KEY: key } = loadEnv(mode, process.cwd(), 'VITE_');
  if ((url || key) && (!url?.startsWith('https://') || !isPublicClientKey(key))) {
    throw new Error('Set an HTTPS Supabase project URL and a publishable or legacy anon public key. Never use a secret or service-role key.');
  }

  return {
    base: './',
    plugins: [VitePWA({
      registerType: 'prompt',
      injectRegister: null,
      manifest: {
        id: './',
        name: 'Home Hub',
        short_name: 'Home Hub',
        description: 'Household modules in one place: Shopping List Pal, To Do and more.',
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
        clientsClaim: true,
        globPatterns: ['**/*.{html,js,css,svg,png,webmanifest}'],
        globIgnores: legacyApps.map(app => `${app}/sw.js`),
        navigateFallback: 'index.html',
        navigateFallbackDenylist: legacyApps.map(app => new RegExp(`/${app}/`)),
      },
    })],
  };
});
