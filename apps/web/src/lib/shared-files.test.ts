// @vitest-environment node

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import script from '../../public/share-target.js?raw'
import {
  clearSharedFiles,
  discardSharedFilesOnEnd,
  readSharedFiles,
  removeSharedFiles,
  sharedFilesId,
} from './shared-files'

const origin = 'https://postfuchs.example'

/**
 * The browser's Cache Storage, kept in memory. Relative addresses resolve
 * against the app's origin, as they do on its pages.
 */
class MemoryCache {
  entries = new Map<
    string,
    { body: ArrayBuffer; headers: [string, string][]; status: number }
  >()
  #url(input: RequestInfo | URL) {
    return new URL(
      typeof input === 'string' || input instanceof URL ? input : input.url,
      origin,
    ).href
  }
  async put(input: RequestInfo | URL, response: Response) {
    this.entries.set(this.#url(input), {
      body: await response.arrayBuffer(),
      headers: [...response.headers],
      status: response.status,
    })
  }
  async match(input: RequestInfo | URL) {
    const entry = this.entries.get(this.#url(input))
    return entry
      ? new Response(entry.body.slice(0), {
          headers: entry.headers,
          status: entry.status,
        })
      : undefined
  }
  async delete(input: RequestInfo | URL) {
    return this.entries.delete(this.#url(input))
  }
}

class MemoryCacheStorage {
  caches = new Map<string, MemoryCache>()
  async open(name: string) {
    let cache = this.caches.get(name)
    if (!cache) {
      cache = new MemoryCache()
      this.caches.set(name, cache)
    }
    return cache
  }
  async has(name: string) {
    return this.caches.has(name)
  }
  async delete(name: string) {
    return this.caches.delete(name)
  }
}

type FetchHandler = (event: {
  request: Request
  respondWith: (answer: Promise<Response>) => void
}) => void

let storage: MemoryCacheStorage
let handlers: FetchHandler[]

beforeEach(() => {
  storage = new MemoryCacheStorage()
  handlers = []
  vi.stubGlobal('caches', storage)
  // The browser's local storage, a dependency of the page side.
  const saved = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
    removeItem: (key: string) => saved.delete(key),
  })
  const worker = {
    caches: storage,
    location: new URL(`${origin}/sw.js`),
    addEventListener: (type: string, handler: FetchHandler) => {
      if (type === 'fetch') handlers.push(handler)
    },
  }
  new Function('self', script)(worker)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** Sends a request through the worker; undefined if it lets it pass. */
async function send(request: Request) {
  let answer: Promise<Response> | undefined
  for (const handler of handlers)
    handler({
      request,
      respondWith: (response) => {
        answer = response
      },
    })
  return answer
}

function share(form: FormData, url = `${origin}/teilen`) {
  return send(new Request(url, { method: 'POST', body: form }))
}

const pdf = (name: string, text = '%PDF-1.4 erfunden') =>
  new File([text], name, { type: 'application/pdf' })

it('keeps shared files and sends the browser to the page with GET', async () => {
  const form = new FormData()
  form.append('files', pdf('Rechnung Muster.pdf'))
  form.append(
    'files',
    new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], 'foto.jpg', {
      type: 'image/jpeg',
    }),
  )
  const answer = await share(form)
  expect(answer?.status).toBe(303)
  expect(answer?.headers.get('location')).toBe(`${origin}/teilen`)

  const shared = await readSharedFiles()
  expect(shared?.failed).toBe(false)
  expect(shared?.text).toBe(false)
  expect(shared?.skipped).toEqual([])
  expect(
    shared?.files.map(({ key, file }) => [key, file.name, file.type]),
  ).toEqual([
    ['/teilen/datei/0', 'Rechnung Muster.pdf', 'application/pdf'],
    ['/teilen/datei/1', 'foto.jpg', 'image/jpeg'],
  ])
  expect(await shared?.files[0]?.file.text()).toBe('%PDF-1.4 erfunden')
})

it('lets every other request pass', async () => {
  const form = () => {
    const data = new FormData()
    data.append('files', pdf('a.pdf'))
    return data
  }
  expect(await send(new Request(`${origin}/teilen`))).toBeUndefined()
  expect(await share(form(), `${origin}/api/uploads`)).toBeUndefined()
  expect(await share(form(), `${origin}/teilen/x`)).toBeUndefined()
  expect(await share(form(), 'https://fremd.example/teilen')).toBeUndefined()
  expect(storage.caches.size).toBe(0)
})

it('never uses a shared name as a storage address', async () => {
  const form = new FormData()
  form.append('files', pdf('../../api/auth/logout\u0000.pdf'))
  await share(form)
  const cache = await storage.open('postfuchs-geteilt')
  expect([...cache.entries.keys()].sort()).toEqual([
    `${origin}/teilen/datei/0`,
    `${origin}/teilen/geteilt.json`,
  ])
  const shared = await readSharedFiles()
  expect(shared?.files[0]?.file.name).toBe('../../api/auth/logout.pdf')
})

it('keeps at most 20 files and none over 50 MB', async () => {
  const form = new FormData()
  form.append(
    'files',
    new File([new Uint8Array(50 * 1024 * 1024 + 1)], 'riesig.pdf'),
  )
  form.append('files', new File([], 'leer.pdf'))
  for (let index = 1; index <= 21; index += 1)
    form.append('files', pdf(`brief-${index}.pdf`))
  await share(form)
  const shared = await readSharedFiles()
  expect(shared?.files).toHaveLength(20)
  expect(shared?.files.at(-1)?.file.name).toBe('brief-20.pdf')
  expect(shared?.skipped).toEqual([
    { name: 'riesig.pdf', reason: 'too-large' },
    { name: 'leer.pdf', reason: 'empty' },
    { name: 'brief-21.pdf', reason: 'too-many' },
  ])
})

it('keeps at most 100 MB in total', async () => {
  const form = new FormData()
  for (const name of ['a.pdf', 'b.pdf', 'c.pdf'])
    form.append('files', new File([new Uint8Array(40 * 1024 * 1024)], name))
  await share(form)
  const shared = await readSharedFiles()
  expect(shared?.files.map(({ file }) => file.name)).toEqual(['a.pdf', 'b.pdf'])
  expect(shared?.skipped).toEqual([{ name: 'c.pdf', reason: 'too-many' }])
})

it('replaces an earlier share', async () => {
  const first = new FormData()
  first.append('files', pdf('alt-1.pdf'))
  first.append('files', pdf('alt-2.pdf'))
  await share(first)
  const second = new FormData()
  second.append('files', pdf('neu.pdf'))
  await share(second)
  const shared = await readSharedFiles()
  expect(shared?.files.map(({ file }) => file.name)).toEqual(['neu.pdf'])
  const cache = await storage.open('postfuchs-geteilt')
  expect(cache.entries.has(`${origin}/teilen/datei/1`)).toBe(false)
})

it('notes text without files and a share it could not read', async () => {
  const form = new FormData()
  form.append('text', 'https://example.org/rechnung')
  await share(form)
  expect(await readSharedFiles()).toMatchObject({
    files: [],
    text: true,
    failed: false,
  })

  const broken = await send(
    new Request(`${origin}/teilen`, {
      method: 'POST',
      headers: { 'Content-Type': 'multipart/form-data; boundary=x' },
      body: 'kein Formular',
    }),
  )
  expect(broken?.status).toBe(303)
  expect(await readSharedFiles()).toMatchObject({ files: [], failed: true })
})

it('forgets uploaded files and empties the cache when none is left', async () => {
  const form = new FormData()
  form.append('files', pdf('a.pdf'))
  form.append('files', pdf('b.pdf'))
  await share(form)
  const id = (await readSharedFiles())?.id ?? ''
  expect(await removeSharedFiles(id, ['/teilen/datei/0'])).toBe(true)
  expect((await readSharedFiles())?.files.map(({ file }) => file.name)).toEqual(
    ['b.pdf'],
  )
  expect(await removeSharedFiles(id, ['/teilen/datei/1'])).toBe(true)
  expect(await readSharedFiles()).toBeNull()
  expect(storage.caches.size).toBe(0)
})

it('leaves a newer share alone when removing or discarding an older one', async () => {
  const first = new FormData()
  first.append('files', pdf('alt.pdf', '%PDF-1.4 alt'))
  await share(first)
  const oldId = (await readSharedFiles())?.id ?? ''
  const second = new FormData()
  second.append('files', pdf('neu.pdf', '%PDF-1.4 neu'))
  await share(second)
  const newId = await sharedFilesId()
  expect(newId).not.toBe(oldId)

  expect(await removeSharedFiles(oldId, ['/teilen/datei/0'])).toBe(false)
  expect(await clearSharedFiles(oldId)).toBe(false)
  const left = await readSharedFiles()
  expect(left?.id).toBe(newId)
  expect(left?.files.map(({ file }) => file.name)).toEqual(['neu.pdf'])
  expect(await left?.files[0]?.file.text()).toBe('%PDF-1.4 neu')

  // A sign-out discards whatever waits.
  expect(await clearSharedFiles()).toBe(true)
  expect(storage.caches.size).toBe(0)
})

it('stores two shares sent at once one after the other, the later wins', async () => {
  const first = new FormData()
  first.append('files', pdf('a-1.pdf', '%PDF-1.4 a-1'))
  first.append('files', pdf('a-2.pdf', '%PDF-1.4 a-2'))
  const second = new FormData()
  second.append('files', pdf('b-1.pdf', '%PDF-1.4 b-1'))
  const answers = await Promise.all([share(first), share(second)])
  expect(answers.map((answer) => answer?.status)).toEqual([303, 303])
  const shared = await readSharedFiles()
  expect(shared?.files.map(({ file }) => file.name)).toEqual(['b-1.pdf'])
  expect(await shared?.files[0]?.file.text()).toBe('%PDF-1.4 b-1')
  const cache = await storage.open('postfuchs-geteilt')
  expect([...cache.entries.keys()].sort()).toEqual([
    `${origin}/teilen/datei/0`,
    `${origin}/teilen/geteilt.json`,
  ])
})

it('names at most 50 refused files, so the share stays readable', async () => {
  const form = new FormData()
  for (let index = 1; index <= 1001; index += 1)
    form.append('files', new File([], `leer-${index}.pdf`))
  form.append('files', pdf('echt.pdf'))
  await share(form)
  const shared = await readSharedFiles()
  expect(shared?.files.map(({ file }) => file.name)).toEqual(['echt.pdf'])
  expect(shared?.skipped).toHaveLength(50)
  expect(shared?.skipped.at(-1)).toEqual({
    name: 'leer-50.pdf',
    reason: 'empty',
  })
})

it('removes invisible and direction-changing characters from names', async () => {
  const form = new FormData()
  form.append(
    'files',
    pdf('\uFEFFRech\u200Bnung\u202Efdp\u2066.exe\u200F\u202A\u2069.pdf'),
  )
  await share(form)
  expect((await readSharedFiles())?.files[0]?.file.name).toBe(
    'Rechnungfdp.exe.pdf',
  )
})

it('discards everything on clearing', async () => {
  const form = new FormData()
  form.append('files', pdf('a.pdf'))
  await share(form)
  await clearSharedFiles()
  expect(await readSharedFiles()).toBeNull()
  expect(storage.caches.size).toBe(0)
})

it('shows nothing without Cache Storage', async () => {
  vi.stubGlobal('caches', undefined)
  expect(await readSharedFiles()).toBeNull()
  // Nothing waits, so nothing newer can be lost.
  await expect(clearSharedFiles()).resolves.toBe(true)
  expect(await sharedFilesId()).toBeNull()
})

it('never shows a share from before a sign-in ended, even if clearing was cut short', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-20T10:00:00Z'))
  const form = new FormData()
  form.append('files', pdf('alt.pdf'))
  await share(form)
  vi.setSystemTime(new Date('2026-12-20T10:05:00Z'))
  // The reload after the end stops the clearing before it is done.
  vi.spyOn(storage, 'delete').mockResolvedValueOnce(false)
  discardSharedFilesOnEnd()
  expect(storage.caches.size).toBe(1)

  expect(await readSharedFiles()).toBeNull()
  expect(storage.caches.size).toBe(0)
  expect(localStorage.getItem('postfuchs-geteilt-ende')).toBeNull()
})

it('shows a share made after a sign-in ended', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-20T10:00:00Z'))
  discardSharedFilesOnEnd()
  vi.setSystemTime(new Date('2026-12-20T10:00:01Z'))
  const form = new FormData()
  form.append('files', pdf('neu.pdf'))
  await share(form)

  expect((await readSharedFiles())?.files.map(({ file }) => file.name)).toEqual(
    ['neu.pdf'],
  )
  expect(localStorage.getItem('postfuchs-geteilt-ende')).toBeNull()
  // Read again: still there.
  expect((await readSharedFiles())?.files).toHaveLength(1)
})
