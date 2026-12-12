import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import type { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, preview, type InlineConfig } from 'vite'
import { expect, it, onTestFinished } from 'vitest'
import { frameProtection } from '../apps/web/frame-protection.js'

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'postfuchs-vite-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const root = join(directory, 'app')
  const denied = join(directory, 'closed.txt')
  await mkdir(join(root, 'dist'), { recursive: true })
  await writeFile(
    join(root, 'index.html'),
    '<!doctype html><title>Test</title>',
  )
  await writeFile(denied, 'Fiktive Vite-Testdatei')
  const config: InlineConfig = {
    root,
    configFile: false,
    envFile: false,
    optimizeDeps: { noDiscovery: true, include: [] },
    logLevel: 'silent',
    plugins: [frameProtection],
    server: { host: '127.0.0.1', fs: { allow: [root] } },
    preview: { host: '127.0.0.1', port: 0 },
  }
  return { config, denied }
}

async function request(server: Server | null, url: string) {
  const address = server?.address()
  if (!address || typeof address === 'string')
    throw new Error('Der Testserver hat keinen HTTP-Port.')
  const response = await fetch(`http://127.0.0.1:${address.port}${url}`, {
    headers: { accept: 'text/html' },
    signal: AbortSignal.timeout(5000),
  })
  await response.text()
  return response
}

function expectFrameProtection(response: Response, status: number) {
  expect(response.status).toBe(status)
  expect(response.headers.get('content-security-policy')).toBe(
    "frame-ancestors 'none'",
  )
  expect(response.headers.get('x-frame-options')).toBe('DENY')
}

it('prevents framing Vite HTML and file-access errors', async () => {
  const { config, denied } = await fixture()
  const dev = await createServer({
    ...config,
    plugins: [
      frameProtection,
      {
        name: 'synthetic-html-error',
        transformIndexHtml() {
          throw new Error('Fiktiver HTML-Fehler')
        },
      },
    ],
  })
  onTestFinished(() => dev.close())
  await dev.listen(0)

  expectFrameProtection(await request(dev.httpServer, '/'), 500)
  expectFrameProtection(await request(dev.httpServer, `/@fs/${denied}`), 403)
  const api = await request(dev.httpServer, '/api/test')
  expect(api.headers.get('content-security-policy')).toBeNull()
  expect(api.headers.get('x-frame-options')).toBeNull()
})

it('prevents framing the Vite preview 404', async () => {
  const { config } = await fixture()
  const server = await preview(config)
  onTestFinished(() => server.close())
  expectFrameProtection(await request(server.httpServer, '/fehlt.js'), 404)
})
