import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.ts',
  use: {
    ...devices['Pixel 7'],
    baseURL: 'http://localhost:4173/home-improvement/shopping-list-pal/',
  },
  webServer: {
    command: 'npm run build && npm run preview -- --port 4173 --strictPort --base /home-improvement/shopping-list-pal/',
    url: 'http://localhost:4173/home-improvement/shopping-list-pal/',
    env: {
      VITE_SUPABASE_URL: 'https://shopping-test.invalid',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
    },
  },
});
