import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { createLogger, defineConfig, type Plugin } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'
import { frameProtection } from './frame-protection.js'

// Same sources as the dev server (apps/server/src/dev.ts): .env.development,
// overridden by the shell environment. The root .env is deliberately ignored.
function apiTarget() {
  const devDefaults = parseEnv(
    readFileSync(
      new URL('../server/.env.development', import.meta.url),
      'utf8',
    ),
  )
  const { POSTFUCHS_PORT: port = '3000', POSTFUCHS_HOST: host = '127.0.0.1' } =
    { ...devDefaults, ...process.env }
  const loopback =
    host === '0.0.0.0' ? '127.0.0.1' : host === '::' ? '::1' : host
  const address = loopback.includes(':') ? `[${loopback}]` : loopback
  return `http://${address}:${port}`
}

// Vite logs the full request URL on proxy errors. API URLs may later carry
// search terms from letters, so those lines are replaced by a neutral message.
const logger = createLogger()
const logError = logger.error.bind(logger)
logger.error = (message, options) => {
  if (message.includes('http proxy error')) {
    logError('API-Server nicht erreichbar (Adresse ausgeblendet).', {
      timestamp: options?.timestamp,
    })
    return
  }
  logError(message, options)
}

// Names one build of the web app (#102). The page carries it in its code, the
// server reads it from build.json and sends it with every answer; when they
// differ, the open page is older than the server. Random only, so it does not
// tell when the server was last updated.
const buildId = randomBytes(8).toString('hex')

const buildFile: Plugin = {
  name: 'postfuchs-build-id',
  apply: 'build',
  generateBundle() {
    this.emitFile({
      type: 'asset',
      fileName: 'build.json',
      source: JSON.stringify({ build: buildId }),
    })
  },
}

export default defineConfig(({ command }) => ({
  customLogger: logger,
  // Empty outside a build (dev server, unit tests): then nothing is compared.
  define: {
    __POSTFUCHS_BUILD__: JSON.stringify(command === 'build' ? buildId : ''),
  },
  plugins: [
    frameProtection,
    react(),
    buildFile,
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      // Registered in src/lib/service-worker.ts, which handles a failed
      // registration (issue #44).
      injectRegister: false,
      manifest: {
        name: 'PostFuchs',
        short_name: 'PostFuchs',
        lang: 'de',
        start_url: '/',
        display: 'standalone',
        // Android "Share" (Web Share Target): the service worker takes this
        // POST in public/share-target.js and keeps the files for /teilen,
        // where nothing is uploaded without a click. Safari ignores it.
        share_target: {
          action: '/teilen',
          method: 'POST',
          enctype: 'multipart/form-data',
          params: {
            title: 'title',
            text: 'text',
            url: 'url',
            files: [
              {
                name: 'files',
                accept: [
                  'application/pdf',
                  '.pdf',
                  'image/jpeg',
                  'image/png',
                  'image/webp',
                  '.jpg',
                  '.jpeg',
                  '.png',
                  '.webp',
                ],
              },
            ],
          },
        },
        theme_color: '#fff8ef',
        background_color: '#fff8ef',
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
          {
            src: '/icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        // registerType 'autoUpdate' sets these only together with the plugin's
        // own registration, which is off (see injectRegister above).
        skipWaiting: true,
        clientsClaim: true,
        // Runs before Workbox's routes and only takes the POST of a share.
        importScripts: ['/share-target.js'],
        globPatterns: [
          'index.html',
          'theme.js',
          'assets/**/*.{js,css,webp}',
          'favicon.ico',
          'apple-touch-icon.png',
        ],
        // Pictures for single situations (empty lists, a page not found, a
        // finished backup, a private letter) load when they are shown, so
        // they do not make the first load of the app bigger. The picture for
        // searches without results stays: it also stands on the page shown
        // when the server cannot be reached.
        globIgnores: [
          'assets/{nothing-to-pay,no-letters,page-not-found,backup-ok,private-letter}-*.webp',
        ],
        navigateFallback: '/index.html',
        // The page for shared files also opens without a connection, so a
        // share from outside the home network does not end on an error page.
        navigateFallbackAllowlist: [/^\/(?:\?.*)?$/, /^\/teilen(?:\?.*)?$/],
        navigateFallbackDenylist: [/^\/api(?:[/?]|$)/, /\.pdf(?:\?|$)/i],
        runtimeCaching: [],
      },
    }),
  ],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  server:
    command === 'serve'
      ? {
          // Vitest also uses "serve" but must not read the dev server's settings.
          proxy:
            process.env.VITEST === 'true'
              ? undefined
              : { '/api': { target: apiTarget() } },
          // Serve only the web app, the shared package and dependencies. Vite would
          // otherwise allow the whole repository, including .dev-data/ with letters.
          fs: {
            strict: true,
            allow: [
              fileURLToPath(new URL('.', import.meta.url)),
              fileURLToPath(new URL('../../packages/shared', import.meta.url)),
              fileURLToPath(new URL('../../node_modules', import.meta.url)),
            ],
          },
        }
      : undefined,
}))
