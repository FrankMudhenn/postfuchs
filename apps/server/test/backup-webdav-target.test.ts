import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { createServer, type RequestListener } from 'node:http'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { describe, expect, it, onTestFinished } from 'vitest'
import {
  webdavTarget,
  type WebDavTargetOptions,
} from '../src/backup/webdav-target.js'
import { BackupError } from '../src/backup/target.js'
import { Secret } from '../src/config.js'
import {
  closeHttpServer,
  listenOnLoopback,
  startWebDavServer,
  webdavPassword,
  webdavUser,
} from './webdav-fixture.js'

// From fixtures/backup-tls/README.md.
const selfSigned =
  '04:69:8C:C0:60:27:8E:35:7A:66:B2:F6:72:2F:81:A9:50:B7:75:07:56:17:43:0E:9F:67:71:AF:40:41:FB:A9'
const otherCertificate =
  '98:1E:D0:D9:6E:7B:7B:1F:81:64:FE:ED:F6:ED:98:97:1C:39:73:86:ED:E8:DA:9C:F1:76:D1:FA:9A:10:41:B3'

function target(port: number, overrides: Partial<WebDavTargetOptions> = {}) {
  return webdavTarget({
    host: '127.0.0.1',
    port,
    encryption: 'none',
    path: '',
    username: webdavUser,
    password: new Secret(webdavPassword),
    operationMs: 5_000,
    ...overrides,
  })
}

async function open(port: number, options?: Partial<WebDavTargetOptions>) {
  const session = await target(port, options).open()
  onTestFinished(() => session.close())
  return session
}

async function httpServer(listener: RequestListener) {
  const server = createServer(listener)
  const port = await listenOnLoopback(server)
  onTestFinished(() => closeHttpServer(server))
  return port
}

function collection(href: string) {
  return `<d:response><d:href>${href}</d:href><d:propstat><d:prop>
    <d:resourcetype><d:collection/></d:resourcetype>
    </d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`
}

function multistatus(...entries: string[]) {
  return `<d:multistatus xmlns:d="DAV:">${entries.join('')}</d:multistatus>`
}

describe('WebDAV backup target', () => {
  it('creates, verifies, renames and removes entries on a NAS with a confirmed certificate', async () => {
    const { port, directory, requests } = await startWebDavServer('selbst')
    const base = join(directory, 'Sicherung März')
    await mkdir(base)
    await writeFile(join(base, 'behalten.txt'), 'bleibt')
    const session = await open(port, {
      encryption: 'tls',
      trust: { pinned: selfSigned },
      path: 'Sicherung März',
    })
    expect(requests).toEqual([{ authorization: true }])

    await session.makeFolder('stand')
    await session.makeFolder('stand')
    await session.makeFolder('stand/objekte')
    expect(
      await session.writeFile(
        'stand/brief.pdf',
        '.tmp-brief',
        Readable.from(['a', Buffer.from('bc')]),
      ),
    ).toBe(3)
    expect(
      (await session.list('stand'))?.sort((a, b) =>
        a.name.localeCompare(b.name),
      ),
    ).toEqual([
      { name: 'brief.pdf', kind: 'file', size: 3 },
      { name: 'objekte', kind: 'folder' },
    ])
    expect((await readdir(join(base, 'stand'))).sort()).toEqual([
      'brief.pdf',
      'objekte',
    ])
    expect(await session.fileSize('stand/brief.pdf')).toBe(3)
    // SHA-256 of the three ASCII bytes abc.
    expect(await session.checksum('stand/brief.pdf', 3)).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
    expect(await session.readFile('stand/brief.pdf', 3)).toEqual(
      Buffer.from('abc'),
    )

    await session.rename('stand', 'fertig')
    expect(await session.list('stand')).toBeUndefined()
    expect(await readFile(join(base, 'fertig', 'brief.pdf'), 'utf8')).toBe(
      'abc',
    )
    await session.removeFile('fertig/brief.pdf')
    await session.removeFile('fertig/brief.pdf')
    await session.removeFolder('fertig/objekte')
    await session.removeFolder('fertig')
    await session.removeFolder('fertig')
    expect(await readdir(directory)).toEqual(['Sicherung März'])
    expect(await readdir(base)).toEqual(['behalten.txt'])
    expect(await readFile(join(base, 'behalten.txt'), 'utf8')).toBe('bleibt')
  })

  it('keeps both files when a rename would replace an existing name', async () => {
    const { port, directory } = await startWebDavServer()
    await writeFile(join(directory, 'alt.txt'), 'alt')
    await writeFile(join(directory, 'neu.txt'), 'neu')
    const session = await open(port)
    await expect(session.rename('alt.txt', 'neu.txt')).rejects.toMatchObject({
      kind: 'failed',
    })
    expect((await readdir(directory)).sort()).toEqual(['alt.txt', 'neu.txt'])
    expect(await readFile(join(directory, 'alt.txt'), 'utf8')).toBe('alt')
    expect(await readFile(join(directory, 'neu.txt'), 'utf8')).toBe('neu')
  })

  it('keeps a nonempty collection, including names a backup cannot use', async () => {
    const { port, directory } = await startWebDavServer()
    const folder = join(directory, 'stand')
    await mkdir(folder)
    await writeFile(join(folder, 'fremde Datei.txt'), 'bleibt')
    const session = await open(port)
    expect(await session.list('stand')).toEqual([
      { name: 'fremde Datei.txt', kind: 'other' },
    ])
    await expect(session.removeFolder('stand')).rejects.toMatchObject({
      kind: 'failed',
    })
    await expect(session.removeFile('stand')).rejects.toMatchObject({
      kind: 'failed',
    })
    expect(await readdir(folder)).toEqual(['fremde Datei.txt'])
    expect(await readFile(join(folder, 'fremde Datei.txt'), 'utf8')).toBe(
      'bleibt',
    )
  })

  it('reports the new fingerprint before sending an HTTP request', async () => {
    const { port, requests } = await startWebDavServer('anderes')
    const seen: string[] = []
    await expect(
      target(port, {
        encryption: 'tls',
        trust: {
          pinned: selfSigned,
          onChanged: (fingerprint) => seen.push(fingerprint),
        },
      }).open(),
    ).rejects.toMatchObject({ kind: 'certificate-changed' })
    expect(seen).toEqual([otherCertificate])
    expect(requests).toEqual([])
  })

  it('sends no HTTP request with an unconfirmed self-signed certificate', async () => {
    const { port, requests } = await startWebDavServer('selbst')
    await expect(
      target(port, { encryption: 'tls', trust: { pinned: null } }).open(),
    ).rejects.toMatchObject({ kind: 'certificate-unconfirmed' })
    expect(requests).toEqual([])
  })

  it('accepts a trusted certificate for 127.0.0.1 without a pin', async () => {
    const { port, ca, requests } = await startWebDavServer('gueltig')
    await open(port, { encryption: 'tls', trust: { pinned: null, ca: [ca!] } })
    expect(requests).toEqual([{ authorization: true }])
  })

  it('reports a rejected login without exposing credentials', async () => {
    const { port, requests } = await startWebDavServer()
    const wrongPassword = 'WebDAV-Falsches-Passwort'
    const error: unknown = await target(port, {
      password: new Secret(wrongPassword),
    })
      .open()
      .catch((error: unknown) => error)
    expect(error instanceof BackupError).toBe(true)
    if (!(error instanceof BackupError))
      throw new Error('Expected a backup error')
    expect(error.kind).toBe('login-failed')
    for (const text of [String(error), error.message, String(error.cause)]) {
      expect(text.includes(webdavUser)).toBe(false)
      expect(text.includes(wrongPassword)).toBe(false)
    }
    expect(requests).toEqual([{ authorization: true }])
  })

  it.each([301, 302])(
    'rejects HTTP %i with no request to the redirect destination',
    async (status) => {
      let redirected = 0
      const otherPort = await httpServer((_request, response) => {
        redirected++
        response.writeHead(500).end()
      })
      let requests = 0
      const port = await httpServer((_request, response) => {
        requests++
        response
          .writeHead(status, {
            Location: `http://127.0.0.1:${otherPort}/elsewhere`,
          })
          .end()
      })
      await expect(target(port).open()).rejects.toMatchObject({
        kind: 'redirected',
      })
      expect(requests).toBe(1)
      expect(redirected).toBe(0)
    },
  )

  it('asks once more with the final slash when a folder is redirected to it', async () => {
    const asked: string[] = []
    const port = await httpServer((request, response) => {
      asked.push(`${request.method} ${request.url}`)
      if (request.url === '/stand')
        response.writeHead(301, { Location: '/stand/' }).end()
      else
        response
          .writeHead(207)
          .end(multistatus(collection(request.url === '/' ? '/' : '/stand/')))
    })
    const session = await open(port)
    expect(await session.fileSize('stand')).toBeUndefined()
    expect(asked).toEqual(['PROPFIND /', 'PROPFIND /stand', 'PROPFIND /stand/'])
  })

  it.each([
    ['another folder', '/anders/'],
    ['the slash added on another server', 'http://203.0.113.5/stand/'],
    ['the slash and a query', '/stand/?x=1'],
  ])('rejects a redirect of a folder to %s', async (_case, location) => {
    const asked: string[] = []
    const port = await httpServer((request, response) => {
      asked.push(`${request.method} ${request.url}`)
      if (request.url === '/')
        response.writeHead(207).end(multistatus(collection('/')))
      else response.writeHead(301, { Location: location }).end()
    })
    const session = await open(port)
    await expect(session.fileSize('stand')).rejects.toMatchObject({
      kind: 'redirected',
    })
    expect(asked).toEqual(['PROPFIND /', 'PROPFIND /stand'])
  })

  it('rejects an address outside the home network', async () => {
    await expect(
      target(443, { host: '203.0.113.5' }).open(),
    ).rejects.toMatchObject({
      kind: 'not-home-network',
    })
  })

  it('writes and reads a file over explicitly unencrypted HTTP', async () => {
    const { port, directory } = await startWebDavServer()
    const session = await open(port)
    expect(
      await session.writeFile(
        'brief.pdf',
        '.tmp-brief',
        Readable.from(['test']),
      ),
    ).toBe(4)
    expect(await session.readFile('brief.pdf', 4)).toEqual(Buffer.from('test'))
    expect(await readdir(directory)).toEqual(['brief.pdf'])
  })

  it('keeps a failing source apart from transfer errors and continues', async () => {
    const { port, directory } = await startWebDavServer()
    const session = await open(port)
    const failing = new Readable({
      read() {
        this.push('ab')
        this.destroy(new BackupError('source-unreadable'))
      },
    })
    await expect(
      session.writeFile('kaputt.pdf', '.tmp-kaputt', failing),
    ).rejects.toMatchObject({ kind: 'source-unreadable' })
    expect(
      await session.writeFile(
        'brief.pdf',
        '.tmp-brief',
        Readable.from(['test']),
      ),
    ).toBe(4)
    expect(await readdir(directory)).toEqual(['brief.pdf'])
  })

  it.each([
    { username: 'name:zusatz' },
    { username: 'name\r\n' },
    { password: new Secret('Test\0Passwort') },
    { password: new Secret('Test\nPasswort') },
    { encryption: 'tls' as const },
  ])(
    'refuses malformed credentials or missing TLS trust before connecting (%#)',
    async (options) => {
      const { port, requests } = await startWebDavServer()
      await expect(target(port, options).open()).rejects.toMatchObject({
        kind: 'failed',
      })
      expect(requests).toEqual([])
    },
  )

  it('distinguishes a missing base folder or a file from a collection', async () => {
    const { port, directory } = await startWebDavServer()
    await writeFile(join(directory, 'brief.pdf'), 'abc')
    for (const path of ['fehlt', 'brief.pdf'])
      await expect(target(port, { path }).open()).rejects.toMatchObject({
        kind: 'target-missing',
      })
    const session = await open(port)
    await expect(session.list('brief.pdf')).rejects.toMatchObject({
      kind: 'target-missing',
    })
  })

  it('passes through the exact download consumer error', async () => {
    const { port, directory } = await startWebDavServer()
    await writeFile(join(directory, 'brief.pdf'), 'abc')
    const session = await open(port)
    const failure = new Error('Consumer rejected the chunk')
    await expect(
      session.downloadFile('brief.pdf', 3, () => {
        throw failure
      }),
    ).rejects.toBe(failure)
    expect(await session.fileSize('brief.pdf')).toBe(3)
  })

  it('accepts absolute hrefs from the requested origin and decodes each name', async () => {
    const port = await httpServer((request, response) => {
      const origin = `http://${request.headers.host}`
      const entries =
        request.headers.depth === '0'
          ? [collection(`${origin}/`)]
          : [
              collection(`${origin}/stand/`),
              collection(`${origin}/stand/%6Fbjekte/`),
            ]
      response.writeHead(207).end(multistatus(...entries))
    })
    const session = await open(port)
    expect(await session.list('stand')).toEqual([
      { name: 'objekte', kind: 'folder' },
    ])
  })

  it.each([
    '/andere/objekte/',
    '/stand/unterordner/objekte/',
    '/stand/%2E%2E/stand/objekte/',
    '/stand/unterordner%2Fobjekte/',
    'http://203.0.113.5/stand/objekte/',
  ])('refuses an href outside the direct children (%s)', async (href) => {
    const port = await httpServer((request, response) => {
      const entries =
        request.headers.depth === '0'
          ? [collection('/')]
          : [collection('/stand/'), collection(href)]
      response.writeHead(207).end(multistatus(...entries))
    })
    const session = await open(port)
    await expect(session.list('stand')).rejects.toMatchObject({
      kind: 'failed',
    })
  })

  it('bounds a chunked PROPFIND response at 16 MiB', async () => {
    const port = await httpServer((_request, response) => {
      response.writeHead(207)
      response.write(multistatus(collection('/')))
      const spaces = Buffer.alloc(1024 * 1024, 0x20)
      for (let count = 0; count < 16; count++) response.write(spaces)
      response.end()
    })
    await expect(target(port).open()).rejects.toMatchObject({ kind: 'failed' })
  })

  it('times out a request while the socket is idle', async () => {
    const port = await httpServer((request) => request.resume())
    await expect(
      target(port, { operationMs: 100 }).open(),
    ).rejects.toMatchObject({
      kind: 'timeout',
    })
  })

  it('aborts an in-flight request', async () => {
    const abort = new AbortController()
    const port = await httpServer((request) => {
      request.resume()
      abort.abort()
    })
    await expect(target(port).open(abort.signal)).rejects.toMatchObject({
      kind: 'interrupted',
    })
  })
})
