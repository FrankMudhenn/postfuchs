// @vitest-environment node

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import script from '../../public/share-target.js?raw'
import {
  clearSharedFiles,
  readSharedFiles,
  removeSharedFiles,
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
  await removeSharedFiles(['/teilen/datei/0'])
  expect((await readSharedFiles())?.files.map(({ file }) => file.name)).toEqual(
    ['b.pdf'],
  )
  await removeSharedFiles(['/teilen/datei/1'])
  expect(await readSharedFiles()).toBeNull()
  expect(storage.caches.size).toBe(0)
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
  await expect(clearSharedFiles()).resolves.toBeUndefined()
})
