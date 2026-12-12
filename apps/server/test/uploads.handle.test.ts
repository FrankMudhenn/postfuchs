import { readdir, readlink } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { expect, it, vi } from 'vitest'
import { receiveUpload } from '../src/documents/upload.js'
import { tempEnvironment } from './fixtures.js'
import { textPdf } from './pdf-fixtures.js'

const hooks = vi.hoisted(() => ({
  linked: undefined as ((source: string) => Promise<void>) | undefined,
}))

// Observes the moment the checked file gets its final name.
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...fs,
    link: async (...args: Parameters<typeof fs.link>) => {
      await hooks.linked?.(String(args[0]))
      return fs.link(...args)
    },
  }
})

/** Files this process holds open, by where they point. */
async function openFiles() {
  const targets: string[] = []
  for (const fd of await readdir('/proc/self/fd'))
    targets.push(await readlink(`/proc/self/fd/${fd}`).catch(() => ''))
  return targets
}

it('keeps the written file open until it is checked under its final name', async () => {
  const { POSTFUCHS_SCAN_DIR: directory } = tempEnvironment()
  let temporary = ''
  let openWhilePublished = false
  hooks.linked = async (source) => {
    temporary = source
    openWhilePublished = (await openFiles()).includes(source)
  }
  try {
    const name = await receiveUpload(
      Readable.from([textPdf(['Hochgeladener Brief'])]),
      directory,
      'Brief.pdf',
      1_000_000,
    )
    expect(name).toMatch(/^Brief-[0-9a-f]{8}\.pdf$/u)
  } finally {
    hooks.linked = undefined
  }
  expect(temporary).toMatch(/\.postfuchs-upload-[0-9a-f]{16}\.part$/u)
  expect(openWhilePublished).toBe(true)
  // And closed afterwards.
  expect(
    (await openFiles()).some((target) => target.startsWith(temporary)),
  ).toBe(false)
})
