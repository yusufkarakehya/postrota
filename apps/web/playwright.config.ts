import { defineConfig, devices } from '@playwright/test';
import { PORTS } from './e2e/settings.mjs';

/** An installed browser such as "msedge" or "chrome", instead of the one Playwright downloads. */
const channel = process.env.E2E_BROWSER_CHANNEL;

export default defineConfig({
  testDir: 'e2e',
  workers: 1,
  timeout: 45_000,
  expect: { timeout: 10_000 },
  reporter: 'list',
  outputDir: 'test-results',
  use: {
    ...devices['Desktop Chrome'],
    ...(channel && { channel }),
    baseURL: `http://localhost:${PORTS.web}`,
    locale: 'tr-TR',
    timezoneId: 'Europe/Istanbul',
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'node e2e/stack.mjs',
    // Answers only when the dashboard reaches the API.
    url: `http://localhost:${PORTS.web}/manage/v1/auth/options`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
