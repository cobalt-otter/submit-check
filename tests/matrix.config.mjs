import { defineConfig } from '@playwright/test';

const channel = process.env.SUBMITCHECK_CHROMIUM_CHANNEL;

export default defineConfig({
  testDir: '.',
  testMatch: 'browser-matrix.spec.mjs',
  outputDir: 'browser.tmp-matrix',
  reporter: 'list',
  workers: 1,
  forbidOnly: true,
  use: {
    headless: true,
    acceptDownloads: true,
  },
  projects: [
    { name: 'chromium', use: { browserName: 'chromium', ...(channel ? { channel } : {}) } },
    { name: 'firefox', use: { browserName: 'firefox' } },
    { name: 'webkit', use: { browserName: 'webkit' } },
  ],
});
