import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  constants,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { open } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import Database from 'better-sqlite3'
import { expect, it, onTestFinished, vi } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import * as archiveFiles from '../src/documents/files.js'
import {
  createLargePages,
  removeLargePages,
  type LargePageLimits,
  type RenderPage,
} from '../src/documents/large-pages.js'
import { ProcessingError } from '../src/ingestion/errors.js'
import { lockLetter } from '../src/ingestion/letter-lock.js'
import { renderPage } from '../src/ingestion/tools.js'
import { testSetupCode, tempEnvironment } from './fixtures.js'
import { textPdf } from './pdf-fixtures.js'
import { startTrashApp } from './trash-fixture.js'

const shaA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const shaB = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
const shaC = 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc'
const smallJpeg = Buffer.from([0xff, 0xd8, 0xff, 0x60, 0xff, 0xd9])
const largeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0x22, 0xff, 0xd9])

function folder(sha256: string) {
  return `2026/11/${sha256}`
}

function putFile(path: string, content: Buffer | string) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}

type Letter = {
  deletedAt?: string
  ocrPath?: string
  ocrStatus?: 'complete' | 'pending' | 'error'
  ocrText?: string | null
  originalPath?: string
  pageCount?: number
  sha256?: string
  source?: 'scan' | 'privat'
}

async function start(
  options: { render?: RenderPage; limits?: Partial<LargePageLimits> } = {},
) {
  const config = loadConfig(tempEnvironment())
  const renderedSources: { path: string; content: Buffer }[] = []
  const render = vi.fn<RenderPage>(
    options.render ??
      (async (path, _page, prefix) => {
        // The renderer gets the copy through the open working folder; where
        // that folder really is, is read while it is open.
        renderedSources.push({
          path: join(realpathSync(dirname(path)), basename(path)),
          content: readFileSync(path),
        })
        writeFileSync(`${prefix}.jpg`, largeJpeg)
      }),
  )
  const app = buildApp(
    config,
    { enabled: false },
    {
      analysis: { start: false },
      largePages: { render, limits: options.limits },
    },
  )
  onTestFinished(() => app.close())
  await app.ready()
  const sqlite = new Database(join(config.dataDir, 'postfuchs.sqlite'))
  onTestFinished(() => {
    sqlite.close()
  })

  const session = await app.inject('/api/auth/session')
  const setup = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    cookies: Object.fromEntries(
      session.cookies.map(({ name, value }) => [name, value]),
    ),
    headers: {
      'x-csrf-token': session.json<{ csrfToken: string }>().csrfToken,
    },
    payload: {
      setupCode: testSetupCode,
      username: 'vorschau.test',
      password: 'synthetic-account-password-1',
    },
  })
  expect(setup.statusCode).toBe(200)
  const cookies = Object.fromEntries(
    setup.cookies.map(({ name, value }) => [name, value]),
  )

  function insert(letter: Letter = {}) {
    const sha256 = letter.sha256 ?? shaA
    return Number(
      sqlite
        .prepare(
          `INSERT INTO document (sha256, source, original_file_name, original_path,
         ocr_path, page_count, ocr_text, ocr_status, analysis_status, deleted_at)
       VALUES (@sha256, @source, @name, @originalPath, @ocrPath, @pageCount,
         @ocrText, @ocrStatus, 'skipped', @deletedAt)`,
        )
        .run({
          sha256,
          source: 'scan',
          name: 'erfundener-brief.pdf',
          originalPath: `${folder(sha256)}/original.pdf`,
          ocrPath: null,
          pageCount: 1,
          ocrText: null,
          ocrStatus: 'complete',
          deletedAt: null,
          ...letter,
        }).lastInsertRowid,
    )
  }
  function archiveFile(storedPath: string, content: Buffer | string) {
    const path = join(config.archiveDir, storedPath)
    putFile(path, content)
    return path
  }
  function searchable(letter: Letter = {}) {
    const ocrPath = `${folder(letter.sha256 ?? shaA)}/durchsuchbar.pdf`
    archiveFile(
      ocrPath,
      textPdf(['Erfundene erste Seite', 'Erfundene zweite Seite']),
    )
    return insert({ ocrPath, ...letter })
  }
  function get(path: string, signedIn = true) {
    return app.inject({
      method: 'GET',
      url: `/api/documents/${path}`,
      cookies: signedIn ? cookies : {},
    })
  }
  return {
    config,
    sqlite,
    render,
    renderedSources,
    get,
    insert,
    archiveFile,
    searchable,
  }
}

it('requires a session for large images and recognized text', async () => {
  const { get, searchable, render } = await start()
  const id = searchable({ ocrText: 'Erfundener Text' })
  expect((await get(`${id}/pages/1/large`, false)).statusCode).toBe(401)
  expect((await get(`${id}/text`, false)).statusCode).toBe(401)
  expect(render).not.toHaveBeenCalled()
})

it('renders page 2 from a temporary copy and reuses the cached JPEG', async () => {
  const { archiveFile, config, get, insert, render, renderedSources } =
    await start()
  const pdf = textPdf(['Erfundene Seite eins', 'Erfundene Seite zwei'])
  const ocrPath = `${folder(shaA)}/durchsuchbar.pdf`
  archiveFile(ocrPath, pdf)
  const id = insert({ ocrPath, pageCount: 2 })
  const response = await get(`${id}/pages/2/large`)
  expect(response.statusCode).toBe(200)
  expect(response.headers).toMatchObject({
    'content-type': 'image/jpeg',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  expect(response.rawPayload).toEqual(
    Buffer.from([0xff, 0xd8, 0xff, 0x22, 0xff, 0xd9]),
  )
  expect(render).toHaveBeenCalledTimes(1)
  expect(render.mock.calls[0]?.[1]).toBe(2)
  expect(render.mock.calls[0]?.[3]).toBe(2200)
  expect(renderedSources[0]?.content).toEqual(pdf)
  const cache = join(config.archiveDir, '.vorschau')
  expect(dirname(renderedSources[0]!.path)).toMatch(
    /^.*\/\.vorschau\/\.arbeit-[^/]+$/u,
  )
  expect(dirname(dirname(renderedSources[0]!.path))).toBe(cache)
  expect(readFileSync(join(cache, shaA, 'seite-002.jpg'))).toEqual(
    Buffer.from([0xff, 0xd8, 0xff, 0x22, 0xff, 0xd9]),
  )
  const cached = await get(`${id}/pages/2/large?versuch=1`)
  expect(cached.statusCode).toBe(200)
  expect(cached.rawPayload).toEqual(
    Buffer.from([0xff, 0xd8, 0xff, 0x22, 0xff, 0xd9]),
  )
  expect(render).toHaveBeenCalledTimes(1)
  expect(readdirSync(cache)).toEqual([shaA])
})

it('does not serve a cached image when the letter goes to the trash during the cache lookup', async () => {
  const { archiveFile, get, render, searchable, sqlite } = await start()
  const id = searchable()
  const cachedPath = `.vorschau/${shaA}/seite-001.jpg`
  archiveFile(cachedPath, largeJpeg)
  const openArchiveFile = archiveFiles.openArchiveFile
  const lookup = vi
    .spyOn(archiveFiles, 'openArchiveFile')
    .mockImplementation(async (dir, path) => {
      const file = await openArchiveFile(dir, path)
      if (path === cachedPath && file) {
        sqlite
          .prepare('UPDATE document SET deleted_at = ? WHERE id = ?')
          .run('2026-11-26T10:00:00.000Z', id)
      }
      return file
    })
  onTestFinished(() => lookup.mockRestore())

  const response = await get(`${id}/pages/1/large`)
  expect(response.statusCode).toBe(404)
  expect(response.json()).toEqual({
    code: 'file-unavailable',
    message: 'Die Datei zu diesem Brief ist nicht verfügbar.',
  })
  expect(render).not.toHaveBeenCalled()
})

it('rejects invalid pages, unknown and trashed letters, and pending recognition', async () => {
  const { get, searchable, render } = await start()
  const active = searchable({ pageCount: 2 })
  const deleted = searchable({
    sha256: shaB,
    deletedAt: '2026-11-26T10:00:00.000Z',
  })
  const pending = searchable({ sha256: shaC, ocrStatus: 'pending' })
  for (const path of [
    `${active}/pages/0/large`,
    `${active}/pages/3/large`,
    `${active}/pages/..%2F..%2Foriginal.pdf/large`,
    '999/pages/1/large',
    `${deleted}/pages/1/large`,
    `${pending}/pages/1/large`,
  ]) {
    expect((await get(path)).statusCode, path).toBe(404)
  }
  expect(render).not.toHaveBeenCalled()
})

it.each([undefined, 'durchsuchbar.pdf'])(
  'renders an unchanged original PDF when the searchable copy %s is unavailable',
  async (ocrName) => {
    const { archiveFile, get, insert, render, renderedSources } = await start()
    const pdf = textPdf(['Erfundenes unverändertes Original'])
    const sha256 = createHash('sha256').update(pdf).digest('hex')
    archiveFile(`${folder(sha256)}/original.pdf`, pdf)
    const id = insert({
      sha256,
      ocrPath: ocrName ? `${folder(sha256)}/${ocrName}` : undefined,
    })
    const response = await get(`${id}/pages/1/large`)
    expect(response.statusCode).toBe(200)
    expect(response.rawPayload).toEqual(
      Buffer.from([0xff, 0xd8, 0xff, 0x22, 0xff, 0xd9]),
    )
    expect(render).toHaveBeenCalledTimes(1)
    expect(renderedSources[0]?.content).toEqual(pdf)
  },
)

it("renders from the letter's own original, never from another letter's searchable copy", async () => {
  const { archiveFile, get, insert, render, renderedSources } = await start()
  const own = textPdf(['Erfundenes eigenes Original'])
  const sha256 = createHash('sha256').update(own).digest('hex')
  archiveFile(`${folder(sha256)}/original.pdf`, own)
  // The stored searchable copy belongs to another letter.
  archiveFile(
    `${folder(shaB)}/durchsuchbar.pdf`,
    textPdf(['Erfundener fremder Brief']),
  )
  const id = insert({ sha256, ocrPath: `${folder(shaB)}/durchsuchbar.pdf` })
  const response = await get(`${id}/pages/1/large`)
  expect(response.statusCode).toBe(200)
  expect(render).toHaveBeenCalledTimes(1)
  expect(renderedSources[0]?.content).toEqual(own)
})

it('falls back to the small image when the original PDF changed', async () => {
  const { archiveFile, config, get, insert, render } = await start()
  const original = textPdf(['Erfundenes unverändertes Original'])
  const sha256 = createHash('sha256').update(original).digest('hex')
  archiveFile(
    `${folder(sha256)}/original.pdf`,
    textPdf(['Ausgetauschtes Original']),
  )
  archiveFile(`${folder(sha256)}/seiten/seite-001.jpg`, smallJpeg)
  const id = insert({ sha256 })
  const response = await get(`${id}/pages/1/large`)
  expect(response.statusCode).toBe(200)
  expect(response.rawPayload).toEqual(
    Buffer.from([0xff, 0xd8, 0xff, 0x60, 0xff, 0xd9]),
  )
  expect(render).not.toHaveBeenCalled()
  expect(readdirSync(join(config.archiveDir, '.vorschau'))).toEqual([])
})

it('falls back to the small image for a photo without a searchable copy', async () => {
  const { archiveFile, get, insert, render } = await start()
  const originalPath = `${folder(shaA)}/original.jpg`
  archiveFile(originalPath, Buffer.from([0xff, 0xd8, 0xff, 0x11]))
  archiveFile(`${folder(shaA)}/seiten/seite-001.jpg`, smallJpeg)
  const id = insert({ originalPath })
  const response = await get(`${id}/pages/1/large`)
  expect(response.statusCode).toBe(200)
  expect(response.rawPayload).toEqual(
    Buffer.from([0xff, 0xd8, 0xff, 0x60, 0xff, 0xd9]),
  )
  expect(render).not.toHaveBeenCalled()
})

it('falls back to the small image when a file blocks the cache directory', async () => {
  const { archiveFile, get, render, searchable } = await start()
  const id = searchable()
  archiveFile('.vorschau', 'Erfundene Datei am Ort des Zwischenspeichers')
  archiveFile(`${folder(shaA)}/seiten/seite-001.jpg`, smallJpeg)

  const response = await get(`${id}/pages/1/large`)
  expect(response.statusCode).toBe(200)
  expect(response.rawPayload).toEqual(
    Buffer.from([0xff, 0xd8, 0xff, 0x60, 0xff, 0xd9]),
  )
  expect(render).not.toHaveBeenCalled()
})

it('falls back to the small image without rendering when the source PDF exceeds the byte limit', async () => {
  const { archiveFile, get, render, searchable } = await start({
    limits: { maxSourceBytes: 10 },
  })
  const id = searchable()
  archiveFile(`${folder(shaA)}/seiten/seite-001.jpg`, smallJpeg)

  const response = await get(`${id}/pages/1/large`)
  expect(response.statusCode).toBe(200)
  expect(response.rawPayload).toEqual(
    Buffer.from([0xff, 0xd8, 0xff, 0x60, 0xff, 0xd9]),
  )
  expect(render).not.toHaveBeenCalled()
})

it.each([
  ['throws', null],
  ['writes more than 16 bytes', Buffer.concat([largeJpeg, Buffer.alloc(11)])],
  ['writes non-JPEG bytes', Buffer.from('kein JPEG')],
])(
  'falls back to the small image when the renderer %s',
  async (_scenario, output) => {
    const { archiveFile, config, get, render, searchable } = await start({
      limits: { maxBytes: 16 },
      render: async (_pdf, _page, prefix) => {
        if (!output) throw new Error('failed to render')
        writeFileSync(`${prefix}.jpg`, output)
      },
    })
    const id = searchable()
    archiveFile(`${folder(shaA)}/seiten/seite-001.jpg`, smallJpeg)
    const response = await get(`${id}/pages/1/large`)
    expect(response.statusCode).toBe(200)
    expect(response.rawPayload).toEqual(
      Buffer.from([0xff, 0xd8, 0xff, 0x60, 0xff, 0xd9]),
    )
    expect(render).toHaveBeenCalledTimes(1)
    expect(readdirSync(join(config.archiveDir, '.vorschau'))).toEqual([])
  },
)

function blockedRenderer() {
  let enter!: () => void
  let release!: () => void
  const entered = new Promise<void>((resolve) => {
    enter = resolve
  })
  const released = new Promise<void>((resolve) => {
    release = resolve
  })
  const render: RenderPage = async (_pdf, _page, prefix, _longSide, signal) => {
    enter()
    await Promise.race([
      released,
      new Promise<never>((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), {
          once: true,
        }),
      ),
    ])
    writeFileSync(`${prefix}.jpg`, largeJpeg)
  }
  return { render, entered, release }
}

it.each([
  ['ocr_status', 'running'],
  ['deleted_at', '2026-11-26T10:00:00.000Z'],
])(
  'rechecks the letter after waiting for its lock when %s changes',
  async (column, value) => {
    const renderer = blockedRenderer()
    const { config, get, render, searchable, sqlite } = await start({
      render: renderer.render,
      limits: { timeoutMs: 3000 },
    })
    const id = searchable()
    const lookup = vi.spyOn(archiveFiles, 'openArchiveFile')
    onTestFinished(() => lookup.mockRestore())
    const unlock = await lockLetter(shaA)
    const response = get(`${id}/pages/1/large`)
    try {
      // The request saw the active letter before starting its cache lookup.
      await vi.waitFor(() => {
        const index = lookup.mock.calls.findIndex(
          ([, path]) => path === `.vorschau/${shaA}/seite-001.jpg`,
        )
        expect(lookup.mock.settledResults[index]?.type).toBe('fulfilled')
      })
      sqlite
        .prepare(`UPDATE document SET ${column} = ? WHERE id = ?`)
        .run(value, id)
      unlock()
      const result = await Promise.race([
        response,
        renderer.entered.then(() => undefined),
      ])
      expect(render).not.toHaveBeenCalled()
      expect(result?.statusCode).toBe(404)
      expect(existsSync(join(config.archiveDir, '.vorschau', shaA))).toBe(false)
    } finally {
      unlock()
      renderer.release()
      await response
    }
  },
)

it('limits requests across letters when one page renders and another waits for the same letter', async () => {
  const renderer = blockedRenderer()
  const { archiveFile, get, insert, render, searchable } = await start({
    render: renderer.render,
    limits: { concurrent: 1, waiting: 1, timeoutMs: 3000 },
  })
  const id = searchable({ pageCount: 3 })
  const ocrPath = `${folder(shaB)}/durchsuchbar.pdf`
  archiveFile(ocrPath, textPdf(['Zweiter Brief']))
  const other = insert({
    ocrPath,
    sha256: shaB,
  })
  const lookup = vi.spyOn(archiveFiles, 'openArchiveFile')
  onTestFinished(() => lookup.mockRestore())
  const first = get(`${id}/pages/1/large`)
  let second: ReturnType<typeof get> | undefined
  try {
    await renderer.entered
    second = get(`${id}/pages/2/large`)
    // Wait for the real cache lookup to finish before sending more requests.
    await vi.waitFor(() => {
      const index = lookup.mock.calls.findIndex(
        ([, path]) => path === `.vorschau/${shaA}/seite-002.jpg`,
      )
      expect(lookup.mock.settledResults[index]?.type).toBe('fulfilled')
    })
    for (const path of [`${other}/pages/1/large`, `${id}/pages/3/large`]) {
      const busy = await get(path)
      expect(busy.statusCode).toBe(503)
      expect(busy.json()).toEqual({
        code: 'page-render-busy',
        message:
          'Gerade werden viele Seiten vergrößert. Bitte versuche es gleich noch einmal.',
      })
    }
    expect(render).toHaveBeenCalledTimes(1)
    renderer.release()
    expect((await first).statusCode).toBe(200)
    expect((await second).statusCode).toBe(200)
    expect(render.mock.calls.map(([, page]) => page)).toEqual([1, 2])
  } finally {
    renderer.release()
    await Promise.all([first, second])
  }
})

it('shares a render between two requests for the same page', async () => {
  const renderer = blockedRenderer()
  const { get, render, searchable } = await start({
    render: renderer.render,
    limits: { concurrent: 1, waiting: 0, timeoutMs: 3000 },
  })
  const id = searchable()
  const lookup = vi.spyOn(archiveFiles, 'openArchiveFile')
  onTestFinished(() => lookup.mockRestore())
  const first = get(`${id}/pages/1/large`)
  try {
    await renderer.entered
    const second = get(`${id}/pages/1/large`)
    await vi.waitFor(() => {
      const checks = lookup.mock.calls
        .map(([, path], index) =>
          path === `.vorschau/${shaA}/seite-001.jpg`
            ? lookup.mock.settledResults[index]?.type
            : undefined,
        )
        .filter(Boolean)
      expect(checks).toEqual(['fulfilled', 'fulfilled'])
    })
    renderer.release()
    const responses = await Promise.all([first, second])
    expect(responses.map((response) => response.statusCode)).toEqual([200, 200])
    for (const response of responses)
      expect(response.rawPayload).toEqual(
        Buffer.from([0xff, 0xd8, 0xff, 0x22, 0xff, 0xd9]),
      )
    expect(render).toHaveBeenCalledTimes(1)
  } finally {
    renderer.release()
  }
})

it.each([
  ['symbolic link', symlinkSync],
  ['hard link', linkSync],
])('never serves the target of a cached %s', async (_kind, link) => {
  const { config, get, render, searchable } = await start()
  const id = searchable()
  const outside = join(config.dataDir, 'erfundener-inhalt.txt')
  writeFileSync(outside, 'geheim')
  const target = join(config.archiveDir, '.vorschau', shaA, 'seite-001.jpg')
  mkdirSync(dirname(target), { recursive: true })
  link(outside, target)
  const response = await get(`${id}/pages/1/large`)
  expect(response.statusCode).toBe(200)
  expect(response.rawPayload).toEqual(
    Buffer.from([0xff, 0xd8, 0xff, 0x22, 0xff, 0xd9]),
  )
  expect(readFileSync(outside, 'utf8')).toBe('geheim')
  expect(render).toHaveBeenCalledTimes(1)
})

it('serves the rendered image without writing through a linked letter cache folder', async () => {
  const { config, get, render, searchable } = await start()
  const id = searchable()
  const outside = join(config.dataDir, 'ausserhalb')
  mkdirSync(outside)
  const root = join(config.archiveDir, '.vorschau')
  mkdirSync(root)
  const folder = join(root, shaA)
  symlinkSync(outside, folder)

  const response = await get(`${id}/pages/1/large`)
  expect(response.statusCode).toBe(200)
  expect(response.rawPayload).toEqual(
    Buffer.from([0xff, 0xd8, 0xff, 0x22, 0xff, 0xd9]),
  )
  expect(render).toHaveBeenCalledTimes(1)
  expect(readdirSync(outside)).toEqual([])
  const entry = lstatSync(folder)
  expect(entry.isSymbolicLink() || entry.isDirectory()).toBe(true)
})

it('falls back to the small image when the cache root is a symbolic link', async () => {
  const { archiveFile, config, get, render, searchable } = await start()
  const id = searchable()
  archiveFile(`${folder(shaA)}/seiten/seite-001.jpg`, smallJpeg)
  const outside = join(config.dataDir, 'ausserhalb')
  mkdirSync(outside)
  symlinkSync(outside, join(config.archiveDir, '.vorschau'))

  const response = await get(`${id}/pages/1/large`)
  expect(response.statusCode).toBe(200)
  expect(response.rawPayload).toEqual(
    Buffer.from([0xff, 0xd8, 0xff, 0x60, 0xff, 0xd9]),
  )
  expect(render).not.toHaveBeenCalled()
  expect(readdirSync(outside)).toEqual([])
})

it('serves nothing and creates no cache when the archive folder becomes a symbolic link', async () => {
  const { archiveFile, config, get, render, searchable } = await start()
  const id = searchable()
  archiveFile(`${folder(shaA)}/seiten/seite-001.jpg`, smallJpeg)
  const target = `${config.archiveDir}-ziel`
  renameSync(config.archiveDir, target)
  symlinkSync(target, config.archiveDir)

  // Files are served only below the archive path fixed at start (#157):
  // not even the small image comes from the link's target.
  const response = await get(`${id}/pages/1/large`)
  expect(response.statusCode).toBe(404)
  expect(render).not.toHaveBeenCalled()
  expect(
    lstatSync(join(target, '.vorschau'), { throwIfNoEntry: false }),
  ).toBeUndefined()
})

it('falls back when the opened working folder moves during rendering', async () => {
  const { archiveFile, config, get, render, searchable } = await start({
    render: async (_pdf, _page, prefix) => {
      writeFileSync(`${prefix}.jpg`, largeJpeg)
      renameSync(realpathSync(dirname(prefix)), movedWork)
    },
  })
  const movedWork = join(config.dataDir, 'verschobene-vorschau')
  const id = searchable()
  archiveFile(`${folder(shaA)}/seiten/seite-001.jpg`, smallJpeg)

  const response = await get(`${id}/pages/1/large`)
  expect(render).toHaveResolvedTimes(1)
  expect(response.statusCode).toBe(200)
  expect(response.rawPayload).toEqual(
    Buffer.from([0xff, 0xd8, 0xff, 0x60, 0xff, 0xd9]),
  )
  expect(
    existsSync(join(config.archiveDir, '.vorschau', shaA, 'seite-001.jpg')),
  ).toBe(false)
})

it('refuses to remove cached pages through a symbolic link to the archive', async () => {
  const { POSTFUCHS_ARCHIVE_DIR: archiveDir } = tempEnvironment()
  const image = join(archiveDir, '.vorschau', shaA, 'seite-001.jpg')
  putFile(image, largeJpeg)
  const link = `${archiveDir}-link`
  symlinkSync(archiveDir, link)

  expect(await removeLargePages(link, shaA)).toBe(false)
  expect(readFileSync(image)).toEqual(
    Buffer.from([0xff, 0xd8, 0xff, 0x22, 0xff, 0xd9]),
  )
})

it('removes a linked letter cache folder without deleting its target files', async () => {
  const { POSTFUCHS_SCAN_DIR: outside, POSTFUCHS_ARCHIVE_DIR: archiveDir } =
    tempEnvironment()
  const image = join(outside, 'seite-001.jpg')
  writeFileSync(image, 'außen')
  const root = join(archiveDir, '.vorschau')
  mkdirSync(root, { recursive: true })
  const folder = join(root, shaA)
  symlinkSync(outside, folder)

  expect(await removeLargePages(archiveDir, shaA)).toBe(true)
  expect(readFileSync(image, 'utf8')).toBe('außen')
  expect(lstatSync(folder, { throwIfNoEntry: false })).toBeUndefined()
})

it('can purge a letter when the cache root is a symbolic link', async () => {
  const { config, letter, send, sqlite } = await startTrashApp()
  const { id, sha256 } = letter()
  const outside = join(config.dataDir, 'ausserhalb')
  const image = join(outside, sha256, 'seite-001.jpg')
  const root = join(config.archiveDir, '.vorschau')
  putFile(image, 'außen')
  symlinkSync(outside, root)

  expect(await removeLargePages(config.archiveDir, sha256)).toBe(true)
  expect(readFileSync(image, 'utf8')).toBe('außen')
  expect(lstatSync(root).isSymbolicLink()).toBe(true)

  expect((await send('POST', '/api/trash', { ids: [id] })).statusCode).toBe(200)
  const purged = await send('POST', '/api/trash/purge', {
    ids: [id],
    seenAt: '2026-11-22T11:00:00.000Z',
  })
  expect(purged.statusCode).toBe(200)
  expect(purged.json()).toEqual({ count: 1 })
  expect(sqlite.prepare('SELECT id FROM document').all()).toEqual([])
  expect(readFileSync(image, 'utf8')).toBe('außen')
})

it('removes a linked cached page without deleting its target file', async () => {
  const { POSTFUCHS_SCAN_DIR: outside, POSTFUCHS_ARCHIVE_DIR: archiveDir } =
    tempEnvironment()
  const image = join(outside, 'seite-001.jpg')
  writeFileSync(image, 'außen')
  const folder = join(archiveDir, '.vorschau', shaA)
  mkdirSync(folder, { recursive: true })
  const cached = join(folder, 'seite-001.jpg')
  symlinkSync(image, cached)

  expect(await removeLargePages(archiveDir, shaA)).toBe(true)
  expect(readFileSync(image, 'utf8')).toBe('außen')
  expect(lstatSync(cached, { throwIfNoEntry: false })).toBeUndefined()
})

it('splits recognized text at form feeds and omits the trailing separator', async () => {
  const { get, insert } = await start()
  const id = insert({
    ocrText: 'Seite eins\fSeite zwei IBAN DE89 3704 0044 0532 0130 00\f',
  })
  const response = await get(`${id}/text`)
  expect(response.statusCode).toBe(200)
  expect(response.json()).toEqual({
    pages: ['Seite eins', 'Seite zwei IBAN DE89 3704 0044 0532 0130 00'],
  })
})

it('serves one page without form feeds and delivers markup as a JSON string', async () => {
  const { get, insert } = await start()
  const id = insert({ ocrText: '<b>x</b>' })
  const response = await get(`${id}/text`)
  expect(response.statusCode).toBe(200)
  expect(response.headers['content-type']).toBe(
    'application/json; charset=utf-8',
  )
  expect(response.json()).toEqual({ pages: ['<b>x</b>'] })
})

it.each([
  ['complete', null],
  ['pending', 'Älterer Text'],
  ['error', 'Älterer Text'],
] as const)(
  'serves no pages with recognition %s and text %s',
  async (ocrStatus, ocrText) => {
    const { get, insert } = await start()
    const id = insert({ ocrStatus, ocrText })
    const response = await get(`${id}/text`)
    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual({ pages: [] })
  },
)

it('protects text from private, trashed and unknown letters', async () => {
  const { get, insert } = await start()
  const privateId = insert({
    source: 'privat',
    ocrText: 'Erfundener privater Brief',
  })
  const deleted = insert({
    sha256: shaB,
    ocrText: 'Erfundener gelöschter Brief',
    deletedAt: '2026-11-26T10:00:00.000Z',
  })
  const response = await get(`${privateId}/text`)
  expect(response.statusCode).toBe(200)
  expect(response.json()).toEqual({ pages: ['Erfundener privater Brief'] })
  expect((await get(`${privateId}/text`, false)).statusCode).toBe(401)
  expect((await get(`${deleted}/text`)).statusCode).toBe(404)
  expect((await get('999/text')).statusCode).toBe(404)
})

it('prunes expired entries, then the oldest above the file limit, and empty folders', async () => {
  const { config, sqlite, archiveFile, render } = await start()
  const cache = createLargePages({
    sqlite,
    archiveDir: config.archiveDir,
    render,
    limits: { maxAgeMs: 60_000, maxFiles: 2 },
    now: () => new Date('2026-11-27T12:00:00.000Z'),
  })
  function cacheFile(path: string, time: string) {
    const saved = archiveFile(`.vorschau/${path}`, largeJpeg)
    utimesSync(saved, new Date(time), new Date(time))
  }
  const root = join(config.archiveDir, '.vorschau')
  cacheFile(`${shaA}/seite-001.jpg`, '2026-11-27T11:59:59.000Z')
  cacheFile(`${shaC}/seite-001.jpg`, '2026-11-27T11:58:00.000Z')
  await cache.prune(true)
  expect(readdirSync(root)).toEqual([shaA])

  cacheFile(`${shaA}/seite-002.jpg`, '2026-11-27T11:59:58.000Z')
  cacheFile(`${shaB}/seite-001.jpg`, '2026-11-27T11:59:57.000Z')
  await cache.prune(true)
  expect(readdirSync(root)).toEqual([shaA])
  expect(readdirSync(join(root, shaA)).sort()).toEqual([
    'seite-001.jpg',
    'seite-002.jpg',
  ])
})

it('prunes cached pages without following a linked letter cache folder', async () => {
  const { config, sqlite, archiveFile, render } = await start()
  const cache = createLargePages({
    sqlite,
    archiveDir: config.archiveDir,
    render,
    limits: { maxFiles: 0 },
  })
  const outside = join(config.dataDir, 'ausserhalb')
  const image = join(outside, 'seite-001.jpg')
  putFile(image, 'außen')
  const cached = archiveFile(`.vorschau/${shaB}/seite-001.jpg`, largeJpeg)
  symlinkSync(outside, join(config.archiveDir, '.vorschau', shaA))

  await cache.prune(true)
  expect(readFileSync(image, 'utf8')).toBe('außen')
  expect(existsSync(cached)).toBe(false)
})

it('cleans up temporary work left by an interrupted render at startup', async () => {
  const { config, sqlite, archiveFile, render } = await start()
  archiveFile('.vorschau/.arbeit-unterbrochen/quelle.pdf', 'Arbeitskopie')
  const retained = archiveFile(`.vorschau/${shaA}/seite-001.jpg`, largeJpeg)
  const time = new Date('2026-11-27T12:00:00.000Z')
  utimesSync(retained, time, time)
  const cache = createLargePages({
    sqlite,
    archiveDir: config.archiveDir,
    render,
    now: () => time,
  })
  await cache.prepare()
  expect(readdirSync(join(config.archiveDir, '.vorschau'))).toEqual([shaA])
  expect(readFileSync(retained)).toEqual(
    Buffer.from([0xff, 0xd8, 0xff, 0x22, 0xff, 0xd9]),
  )
})

it('prunes two recently rendered pages down to the file limit after one minute', async () => {
  const { config, sqlite, searchable, render } = await start()
  const id = searchable({ pageCount: 2 })
  const cache = createLargePages({
    sqlite,
    archiveDir: config.archiveDir,
    render,
    limits: { maxFiles: 1 },
  })
  const folder = join(config.archiveDir, '.vorschau', shaA)
  const files = () => readdirSync(folder).sort()
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(new Date('2026-11-27T12:00:00.000Z'))
  try {
    await cache.prepare()
    expect((await cache.get(id, 1)).kind).toBe('image')
    expect((await cache.get(id, 2)).kind).toBe('image')
    for (const [file, time] of [
      ['seite-001.jpg', '2026-11-27T11:59:58.000Z'],
      ['seite-002.jpg', '2026-11-27T11:59:59.000Z'],
    ] as const) {
      utimesSync(join(folder, file), new Date(time), new Date(time))
    }
    expect(files()).toEqual(['seite-001.jpg', 'seite-002.jpg'])
    await vi.advanceTimersByTimeAsync(60_000)
    vi.useRealTimers()
    // The timer starts pruning, then the filesystem work completes asynchronously.
    await vi.waitFor(() => expect(files()).toEqual(['seite-002.jpg']), {
      timeout: 2000,
    })
  } finally {
    cache.stop()
    vi.useRealTimers()
  }
}, 5000)

it('prunes older cached pages when a cache hit follows the one-minute interval', async () => {
  const { config, sqlite, searchable, render } = await start()
  const id = searchable({ pageCount: 2 })
  let time = new Date('2026-11-27T12:00:00.000Z')
  const cache = createLargePages({
    sqlite,
    archiveDir: config.archiveDir,
    render,
    limits: { maxFiles: 1 },
    now: () => time,
  })
  onTestFinished(() => cache.stop())
  await cache.prepare()
  expect((await cache.get(id, 1)).kind).toBe('image')
  expect((await cache.get(id, 2)).kind).toBe('image')
  const folder = join(config.archiveDir, '.vorschau', shaA)
  utimesSync(join(folder, 'seite-001.jpg'), time, time)
  const newer = new Date('2026-11-27T12:00:01.000Z')
  utimesSync(join(folder, 'seite-002.jpg'), newer, newer)
  expect(readdirSync(folder).sort()).toEqual(['seite-001.jpg', 'seite-002.jpg'])

  // Advance only the cache clock so the scheduled cleanup cannot satisfy the test.
  time = new Date('2026-11-27T12:01:01.000Z')
  const hit = await cache.get(id, 2)
  if (hit.kind === 'cached') hit.stream.destroy()
  expect(hit.kind).toBe('cached')
  expect(render).toHaveBeenCalledTimes(2)
  await vi.waitFor(
    () => expect(readdirSync(folder)).toEqual(['seite-002.jpg']),
    {
      timeout: 2000,
    },
  )
})

function jpegSize(image: Buffer) {
  expect(image.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]))
  for (let offset = 2; offset + 9 <= image.length;) {
    if (image[offset] !== 0xff) break
    const marker = image[offset + 1]
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2)
      return {
        width: image.readUInt16BE(offset + 7),
        height: image.readUInt16BE(offset + 5),
      }
    if (marker === 0xda || marker === 0xd9) break
    offset += 2 + image.readUInt16BE(offset + 2)
  }
  throw new Error('JPEG has no Start of Frame marker.')
}

const hasPdftoppm =
  spawnSync('pdftoppm', ['-v'], { stdio: 'ignore', timeout: 10_000 }).error ===
  undefined

it.skipIf(!hasPdftoppm)(
  'renders a 1700 by 2200 pixel JPEG through an open folder handle',
  async () => {
    const { POSTFUCHS_SCAN_DIR: directory } = tempEnvironment()
    putFile(join(directory, 'quelle.pdf'), textPdf(['Erfundener Brief']))
    const folder = await open(
      directory,
      constants.O_RDONLY | constants.O_DIRECTORY,
    )
    onTestFinished(() => folder.close())
    const path = `/proc/self/fd/${folder.fd}`

    await renderPage(
      `${path}/quelle.pdf`,
      1,
      `${path}/seite`,
      2200,
      new AbortController().signal,
      30_000,
    )
    expect(jpegSize(readFileSync(join(directory, 'seite.jpg')))).toEqual({
      width: 1700,
      height: 2200,
    })
  },
  35_000,
)

it('rejects separate folder handles for the PDF and JPEG', async () => {
  const { POSTFUCHS_SCAN_DIR: source, POSTFUCHS_SCAN_PRIVATE_DIR: target } =
    tempEnvironment()
  const input = await open(source, constants.O_RDONLY | constants.O_DIRECTORY)
  onTestFinished(() => input.close())
  const output = await open(target, constants.O_RDONLY | constants.O_DIRECTORY)
  onTestFinished(() => output.close())

  // Reaching the helper runner would throw the abort reason instead.
  await expect(
    renderPage(
      `/proc/self/fd/${input.fd}/quelle.pdf`,
      1,
      `/proc/self/fd/${output.fd}/seite`,
      2200,
      AbortSignal.abort(),
      30_000,
    ),
  ).rejects.toBeInstanceOf(ProcessingError)
})

it.skipIf(!hasPdftoppm)(
  'renders a 612 by 792 point PDF page at 1700 by 2200 pixels',
  async () => {
    const { POSTFUCHS_ARCHIVE_DIR: directory } = tempEnvironment()
    const pdf = join(directory, 'brief.pdf')
    const prefix = join(directory, 'seite')
    putFile(pdf, textPdf(['Erfundener Brief für die große Vorschau']))
    await renderPage(pdf, 1, prefix, 2200, AbortSignal.timeout(3000), 3000)
    expect(jpegSize(readFileSync(join(directory, 'seite.jpg')))).toEqual({
      width: 1700,
      height: 2200,
    })
  },
)

it.skipIf(!hasPdftoppm)(
  'renders the second, landscape PDF page at 2200 by 1700 pixels',
  async () => {
    const { POSTFUCHS_ARCHIVE_DIR: directory } = tempEnvironment()
    const pdf = join(directory, 'brief.pdf')
    const prefix = join(directory, 'seite')
    putFile(
      pdf,
      textPdf(
        ['Erfundene Seite im Hochformat'],
        ['Erfundene Seite im Querformat'],
      ),
    )
    await renderPage(pdf, 2, prefix, 2200, AbortSignal.timeout(3000), 3000)
    expect(jpegSize(readFileSync(join(directory, 'seite.jpg')))).toEqual({
      width: 2200,
      height: 1700,
    })
  },
)
