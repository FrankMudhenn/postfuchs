import { defineConfig } from 'vitest/config'
import { sanitizeTestProcessEnvironment } from './scripts/test-environment.mjs'

sanitizeTestProcessEnvironment()

export default defineConfig({
  // Inline projects share this config. The web project loads its own.
  envDir: false,
  test: {
    projects: [
      {
        test: {
          name: 'scripts',
          include: ['scripts/**/*.test.ts'],
        },
      },
      {
        test: {
          name: 'shared',
          include: ['packages/shared/src/**/*.test.ts'],
        },
      },
      {
        test: {
          name: 'e2e-support',
          include: ['e2e/support/**/*.test.ts'],
        },
      },
      {
        test: {
          name: 'server',
          include: ['apps/server/test/**/*.test.ts'],
          // Only a guard against hanging tests: waits inside the tests end as
          // soon as their condition holds, so a busy machine just takes
          // longer instead of failing (#34, #51).
          testTimeout: 30_000,
        },
      },
      {
        extends: './apps/web/vite.config.ts',
        root: './apps/web',
        envDir: false,
        test: {
          name: 'web',
          environment: 'jsdom',
          include: ['src/**/*.test.{ts,tsx}'],
          setupFiles: ['src/test-support/i18n-setup.ts'],
          // The device runs in a zone that is neither the server's
          // (Europe/Berlin in the tests) nor UTC, so a time shown in the
          // device's zone instead of the server's fails on every machine.
          env: { TZ: 'Asia/Tokyo' },
          // A guard against hanging tests, as for the server: typing into a
          // form takes about 0.5 s alone and passed 5 s in a full run on a
          // busy machine.
          testTimeout: 30_000,
        },
      },
    ],
  },
})
