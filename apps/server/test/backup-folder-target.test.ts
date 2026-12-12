import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { folderTarget } from '../src/backup/folder-target.js'

vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof fs>()
  return { ...original, open: vi.fn(original.open) }
})

it('hashes the full file only at its expected length and honors abort', async () => {
  const root = await fs.mkdtemp(join(tmpdir(), 'postfuchs-leseprobe-'))
  onTestFinished(() => fs.rm(root, { recursive: true, force: true }))
  await fs.writeFile(join(root, 'kopie'), '%PDF-1.4 Erfundener Brief B, privat')
  const session = await folderTarget({ root, otherDrivesThan: [] }).open()
  await expect(session.checksum('kopie', 35)).resolves.toBe(
    '8fdb9ee1fa85a447720460ae65131189bd713549ec74edec47861d00522afe32',
  )
  await expect(session.checksum('kopie', 34)).rejects.toMatchObject({
    kind: 'failed',
  })
  await expect(session.checksum('kopie', 36)).rejects.toMatchObject({
    kind: 'failed',
  })
  await expect(
    session.checksum('kopie', 35, AbortSignal.abort()),
  ).rejects.toMatchObject({
    kind: 'interrupted',
  })
}, 2_000)

it.each([
  'ETIMEDOUT',
  'EHOSTDOWN',
  'EHOSTUNREACH',
  'ENETDOWN',
  'ENETUNREACH',
  'ENOTCONN',
  'ECONNRESET',
  'ECONNABORTED',
  'ESTALE',
  'EIO',
])(
  'reports %s during folder read-back as failed',
  async (code) => {
    const root = await fs.mkdtemp(join(tmpdir(), 'postfuchs-lesefehler-'))
    onTestFinished(() => fs.rm(root, { recursive: true, force: true }))
    const session = await folderTarget({ root, otherDrivesThan: [] }).open()
    vi.mocked(fs.open).mockRejectedValueOnce(
      Object.assign(new Error('simulated read error'), { code }),
    )
    await expect(session.checksum('kopie', 35)).rejects.toMatchObject({
      kind: 'failed',
    })
  },
  2_000,
)
