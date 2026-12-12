import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { defineConfig, devices } from '@playwright/test'
import { createRunDir } from './e2e/support/run-dirs.mjs'
import { sandboxProblem } from './e2e/support/sandbox.mjs'
import { host, testServers } from './e2e/support/servers.mjs'

// Only the main runner: browsers crash in the Codex sandbox unless its network
// is allowed (docs/browser-tests.md), so the run stops with a message first.
// Browser profiles and other temp files stay inside the project instead of
// /tmp; workers and web servers inherit TMPDIR, and
// e2e/support/global-teardown.ts removes it after the run.
if (process.env.TEST_WORKER_INDEX === undefined) {
  const problem = sandboxProblem()
  if (problem) throw new Error(problem)

  process.env.TMPDIR = createRunDir(
    fileURLToPath(new URL('e2e/.tmp/', import.meta.url)),
  )
}

// Resolved from apps/web, so it also works if npm installs vite there.
const viteCli = fileURLToPath(
  new URL(
    'bin/vite.js',
    pathToFileURL(
      createRequire(new URL('apps/web/package.json', import.meta.url)).resolve(
        'vite/package.json',
      ),
    ),
  ),
)

// Ports and run id come from e2e/support/run-e2e.mjs (`npm run test:e2e`).
const { main, ablage, regalStart, notizen } = testServers()

const serverOptions = {
  reuseExistingServer: false,
  gracefulShutdown: { signal: 'SIGTERM', timeout: 5_000 },
  timeout: 30_000,
  stdout: 'ignore',
  stderr: 'pipe',
} as const

// Each test server gets its own `vite preview`, which passes /api on to it.
export function testServer(
  { apiPort, apiURL, webPort, baseURL }: ReturnType<typeof testServers>['main'],
  name: string,
) {
  const env = {
    POSTFUCHS_HOST: host,
    POSTFUCHS_PORT: String(apiPort),
    POSTFUCHS_E2E_SERVER: name,
    POSTFUCHS_SOURCE_URL: 'https://github.com/FrankMudhenn/postfuchs',
    ANTHROPIC_API_KEY: '',
  }
  return [
    {
      ...serverOptions,
      command: 'node e2e/support/start-server.mjs',
      url: `${apiURL}/api/status`,
      env,
    },
    {
      ...serverOptions,
      // vite directly instead of npm, so stopping it does not log an npm error.
      // The path comes from the environment, so the shell never expands it.
      // Several previews of the same app run side by side on purpose; since
      // vite 8.4 that needs --bypass-lock, or the second one refuses to start.
      command: `node "$POSTFUCHS_E2E_VITE_CLI" preview --bypass-lock --strictPort --host ${host} --port ${webPort}`,
      cwd: 'apps/web',
      url: baseURL,
      env: { ...env, POSTFUCHS_E2E_VITE_CLI: viteCli },
    },
  ]
}

export default defineConfig({
  testDir: 'e2e/tests',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: Number(process.env.POSTFUCHS_E2E_RETRIES ?? 0),
  // At most two workers, in the CI and on the shared development machine (#74).
  workers: 2,
  use: {
    // Browser windows are forbidden in this suite.
    headless: true,
    baseURL: main.baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
    locale: 'de-DE',
    timezoneId: 'Europe/Berlin',
  },
  globalSetup: './e2e/support/global-setup.ts',
  globalTeardown: './e2e/support/global-teardown.ts',
  outputDir: 'e2e/.output/test-results',
  reporter: [
    ['list'],
    ['html', { outputFolder: 'e2e/.output/report', open: 'never' }],
  ],
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],
  webServer: [
    ...testServer(main, 'haupt'),
    ...testServer(ablage, 'ablage'),
    ...testServer(regalStart, 'regal-start'),
    ...testServer(notizen, 'notizen'),
  ],
})
