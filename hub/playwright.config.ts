import { defineConfig, devices } from '@playwright/test';

const base = 'http://localhost:4173/home-improvement/';

// Runs the shell tests and every module's phone tests against one Home Hub build.
export default defineConfig({
  testDir: '..',
  testMatch: ['hub/tests/**/*.spec.ts', 'modules/*/tests/**/*.spec.ts'],
  testIgnore: '**/node_modules/**',
  use: { ...devices['Pixel 7'], baseURL: base },
  webServer: {
    command: 'npm run build && npm run preview -- --port 4173 --strictPort --base /home-improvement/',
    url: base,
    env: {
      VITE_SUPABASE_URL: 'https://hub-test.invalid',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
    },
  },
});
