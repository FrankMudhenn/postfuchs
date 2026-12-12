import { defineConfig, devices } from '@playwright/test'
import base, { testServer } from './playwright.config'
import { testServers } from './e2e/support/servers.mjs'

// Screenshots for the project website (site/), taken from the app with
// invented letters on its own test server. Started with `npm run site:shots`,
// which goes through e2e/support/run-e2e.mjs like every browser run.
const { webseite } = testServers()

export default defineConfig({
  ...base,
  testDir: 'e2e/webseite',
  testMatch: '*.shots.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  use: { ...base.use, baseURL: webseite.baseURL, serviceWorkers: 'block' },
  globalSetup: './e2e/webseite/global-setup.ts',
  outputDir: 'e2e/.output/webseite-results',
  reporter: [['list']],
  // Firefox only: its built-in PDF viewer shows the letter next to the
  // cards, which Chromium without a window leaves blank. The phone picture
  // uses the width of a Pixel 7; the layout depends on the width alone.
  projects: [
    {
      name: 'rechner',
      use: {
        ...devices['Desktop Firefox'],
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 1.5,
        colorScheme: 'light',
      },
    },
    {
      name: 'handy',
      use: {
        ...devices['Desktop Firefox'],
        viewport: { width: 412, height: 839 },
        deviceScaleFactor: 2.625,
        colorScheme: 'light',
      },
    },
  ],
  webServer: testServer(webseite, 'webseite'),
})
