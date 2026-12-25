import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'tests/e2e',
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? [['list'], ['github']] : 'list',
  outputDir: 'test-results/local',
  use: {
    screenshot: 'only-on-failure',
    actionTimeout: 5000,
    baseURL: 'http://127.0.0.1:4183',
    viewport: { width: 1360, height: 1020 },
  },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    { name: 'webkit', use: { browserName: 'webkit' } },
  ],
  webServer: {
    command:
      'npm run build -- --mode e2e --outDir test-results/preview && npm run preview -- --outDir test-results/preview --host 127.0.0.1 --port 4183 --strictPort --mode e2e',
    url: 'http://127.0.0.1:4183',
    env: {
      VITE_SUPABASE_URL: 'http://127.0.0.1:4183',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_synthetic',
    },
  },
})
