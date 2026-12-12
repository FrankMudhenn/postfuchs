import { readdir, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import Fastify from 'fastify'
import { expect, it } from 'vitest'
import { tempEnvironment } from './fixtures.js'
import { ingestionFixture } from './ingestion-fixtures.js'

it('cleans up upload leftovers once they age during scanner-only use', async () => {
  const fixture = ingestionFixture(
    Fastify().log,
    tempEnvironment({ legacy: true }),
  )
  const { scanDir, scanPrivateDir, scanLegacyDir } = fixture.config
  const directories = [scanDir, scanPrivateDir, scanLegacyDir!]
  const leftover = '.postfuchs-upload-0123456789abcdef.part'
  const other = '.anderer-upload.part'
  for (const directory of directories) {
    await writeFile(join(directory, leftover), '%PDF-1.7\nErfundener Teilbrief')
    await writeFile(join(directory, other), 'Erfunden')
  }
  let now = 0
  fixture.start({ clock: () => now })
  await fixture.fullPass()
  now = 180_000
  await fixture.fullPass()
  for (const directory of directories)
    expect(await readdir(directory)).toContain(leftover)

  const old = new Date(Date.now() - 7_200_000)
  for (const directory of directories) {
    await utimes(join(directory, leftover), old, old)
    await utimes(join(directory, other), old, old)
  }
  now = 360_000
  await fixture.fullPass()
  for (const directory of directories) {
    const names = await readdir(directory)
    expect(names).not.toContain(leftover)
    expect(names).toContain(other)
  }
})
