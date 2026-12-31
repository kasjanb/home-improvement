import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.ts',
  use: {
    ...devices['Pixel 7'],
    baseURL: 'http://localhost:4174/home-improvement/todo/',
    timezoneId: 'Europe/London',
    locale: 'en-GB',
  },
  webServer: {
    command: 'npm run build && npm run preview -- --port 4174 --strictPort --base /home-improvement/todo/',
    url: 'http://localhost:4174/home-improvement/todo/',
    env: {
      VITE_SUPABASE_URL: 'https://todo-test.invalid',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
    },
  },
});
