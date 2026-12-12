import { mkdirSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { loadConfig } from '../src/config.js'
import { openArchiveFile } from '../src/documents/files.js'
import { tempEnvironment } from './fixtures.js'

const hooks = vi.hoisted(() => ({
  resolved: undefined as (() => void) | undefined,
}))

// Runs a step right after the path was checked and before it is opened.
vi.mock('../src/ingestion/archive.js', async (importOriginal) => {
  const archive =
    await importOriginal<typeof import('../src/ingestion/archive.js')>()
  return {
    ...archive,
    resolveArchivePath: async (
      ...args: Parameters<typeof archive.resolveArchivePath>
    ) => {
      const path = await archive.resolveArchivePath(...args)
      hooks.resolved?.()
      return path
    },
  }
})

const own = `2026/11/${'a'.repeat(64)}`
const other = `2026/11/${'b'.repeat(64)}`

it("never opens another letter's file when a folder becomes a link meanwhile", async () => {
  const { archiveDir } = loadConfig(tempEnvironment())
  for (const [folder, text] of [
    [own, 'eigener Brief'],
    [other, 'fremder Brief'],
  ] as const) {
    mkdirSync(join(archiveDir, folder), { recursive: true })
    writeFileSync(join(archiveDir, folder, 'original.pdf'), text)
  }
  // The letter's folder is swapped for a link to another letter's folder,
  // which lies inside the archive as well.
  hooks.resolved = () => {
    renameSync(join(archiveDir, own), join(archiveDir, `${own}-alt`))
    symlinkSync(join(archiveDir, other), join(archiveDir, own))
  }
  try {
    expect(await openArchiveFile(archiveDir, `${own}/original.pdf`)).toBe(
      undefined,
    )
  } finally {
    hooks.resolved = undefined
  }
})

it('opens the file asked for when nothing changes', async () => {
  const { archiveDir } = loadConfig(tempEnvironment())
  mkdirSync(join(archiveDir, own), { recursive: true })
  writeFileSync(join(archiveDir, own, 'original.pdf'), 'eigener Brief')
  const file = await openArchiveFile(archiveDir, `${own}/original.pdf`)
  expect(file?.size).toBe(13)
  file?.stream.destroy()
})
