import { defineConfig, devices } from '@playwright/test'
import base, { testServer } from './playwright.config'
import { testServers } from './e2e/support/servers.mjs'

// Screenshots for the project website (site/), taken from the app with
// invented letters on its own test server. Started with `npm run site:shots`,
// which goes through e2e/support/run-e2e.mjs like every browser run.
const { webseite, webseiteEn } = testServers()

export default defineConfig({
  ...base,
  testDir: 'e2e/webseite',
  testMatch: '*.shots.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  use: {
    ...base.use,
    ...devices['Desktop Firefox'],
    serviceWorkers: 'block',
    colorScheme: 'light',
  },
  globalSetup: './e2e/webseite/global-setup.ts',
  outputDir: 'e2e/.output/webseite-results',
  reporter: [['list']],
  // Each locale gets its own letters, scanner account and session.
  projects: [
    { locale: 'de-DE', baseURL: webseite.baseURL },
    { locale: 'en-GB', baseURL: webseiteEn.baseURL },
  ].flatMap(({ locale, baseURL }) => [
    {
      name: `rechner-${locale}`,
      grepInvert: /@phone/u,
      use: {
        baseURL,
        locale,
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 1.5,
      },
    },
    {
      name: `handy-${locale}`,
      grep: /@phone/u,
      use: {
        baseURL,
        locale,
        viewport: { width: 412, height: 839 },
        deviceScaleFactor: 2.625,
      },
    },
  ]),
  webServer: [
    ...testServer(webseite, 'webseite'),
    ...testServer(webseiteEn, 'webseite-en'),
  ],
})
