import { posix } from 'node:path'
import { Readable } from 'node:stream'
import { expect, it, vi } from 'vitest'
import {
  remoteSession,
  type RemotePrimitives,
} from '../src/backup/remote-session.js'
import { BackupError, type TargetEntry } from '../src/backup/target.js'

class MemoryRemote implements RemotePrimitives {
  readonly entries = new Map<string, Buffer | null>([['stand', null]])
  readonly calls: string[] = []
  loseUploadByte = false

  async list(path: string) {
    this.calls.push('list')
    if (this.entries.get(path) !== null) return undefined
    const children: TargetEntry[] = []
    for (const child of this.entries.keys()) {
      if (posix.dirname(child) === path)
        children.push((await this.entry(child))!)
    }
    return children
  }

  async entry(path: string): Promise<TargetEntry | undefined> {
    this.calls.push('entry')
    const content = this.entries.get(path)
    if (content === undefined) return undefined
    const name = posix.basename(path)
    return content === null
      ? { name, kind: 'folder' }
      : { name, kind: 'file', size: content.length }
  }

  async createFolder(path: string) {
    this.calls.push('createFolder')
    if (this.entries.has(path)) return false
    this.entries.set(path, null)
    return true
  }

  async upload(path: string, input: Readable) {
    this.calls.push('upload')
    const chunks: Buffer[] = []
    for await (const chunk of input) chunks.push(Buffer.from(chunk))
    const content = Buffer.concat(chunks)
    this.entries.set(
      path,
      this.loseUploadByte ? content.subarray(0, -1) : content,
    )
    return content.length
  }

  async move(from: string, to: string, overwrite: boolean) {
    this.calls.push('move')
    const content = this.entries.get(from)
    if (content === undefined || (!overwrite && this.entries.has(to)))
      throw new BackupError('failed')
    this.entries.set(to, content)
    this.entries.delete(from)
  }

  async download(path: string, onChunk: (chunk: Buffer) => void) {
    this.calls.push('download')
    const content = this.entries.get(path)
    if (!content) throw new BackupError('target-missing')
    onChunk(content)
  }

  async removeFile(path: string) {
    this.calls.push('removeFile')
    if (this.entries.get(path)) this.entries.delete(path)
  }

  async removeFolder(path: string) {
    this.calls.push('removeFolder')
    if (this.entries.get(path) === null) this.entries.delete(path)
  }

  async close() {
    this.calls.push('close')
  }
}

it('publishes the temporary file under its final name and returns the byte count', async () => {
  const remote = new MemoryRemote()
  const session = remoteSession(remote, { canReplace: true })

  await expect(
    session.writeFile(
      'stand/brief.txt',
      '.tmp-brief',
      Readable.from(['PostFuchs']),
    ),
  ).resolves.toBe(9)
  expect(remote.entries.get('stand/brief.txt')).toEqual(
    Buffer.from('PostFuchs'),
  )
  expect(remote.entries.has('stand/.tmp-brief')).toBe(false)
})

it('removes a temporary file if the remote stores fewer bytes than were sent', async () => {
  const remote = new MemoryRemote()
  remote.loseUploadByte = true
  const session = remoteSession(remote, { canReplace: true })

  await expect(
    session.writeFile(
      'stand/brief.txt',
      '.tmp-brief',
      Readable.from(['PostFuchs']),
    ),
  ).rejects.toMatchObject({ kind: 'failed' })
  expect(remote.entries.has('stand/.tmp-brief')).toBe(false)
  expect(remote.entries.has('stand/brief.txt')).toBe(false)
})

it('rejects a rename to an existing name before moving the file', async () => {
  const remote = new MemoryRemote()
  remote.entries.set('stand/brief.txt', Buffer.from('PostFuchs'))
  remote.entries.set('stand/kopie.txt', Buffer.from('Kopie'))
  const session = remoteSession(remote, { canReplace: true })

  await expect(
    session.rename('stand/brief.txt', 'stand/kopie.txt'),
  ).rejects.toMatchObject({ kind: 'failed' })
  expect(remote.calls).not.toContain('move')
})

it('does not upload or read the input when replacement is unsupported', async () => {
  const remote = new MemoryRemote()
  remote.entries.set('stand/brief.txt', Buffer.from('Kopie'))
  const session = remoteSession(remote, { canReplace: false })
  const content = Readable.from(['PostFuchs'])
  const read = vi.spyOn(content, 'read')

  await expect(
    session.replaceFile('stand/brief.txt', '.tmp-brief', content),
  ).resolves.toBe(false)
  expect(remote.calls).toEqual([])
  expect(read).not.toHaveBeenCalled()
})

it('hashes a file only if it has exactly the expected size', async () => {
  const remote = new MemoryRemote()
  remote.entries.set('stand/brief.txt', Buffer.from('PostFuchs'))
  const session = remoteSession(remote, { canReplace: true })

  await expect(session.checksum('stand/brief.txt', 10)).rejects.toMatchObject({
    kind: 'failed',
  })
  await expect(session.checksum('stand/brief.txt', 9)).resolves.toBe(
    '5f075b458bfee8d27f92728828f0af669e1424c2557d7f308baec3a655137d98',
  )
})

it('rejects a path containing .. before calling a remote primitive', async () => {
  const remote = new MemoryRemote()
  remote.entries.set('stand/brief.txt', Buffer.from('PostFuchs'))
  const session = remoteSession(remote, { canReplace: true })

  await expect(
    session.rename('stand/brief.txt', 'stand/../kopie.txt'),
  ).rejects.toMatchObject({ kind: 'failed' })
  expect(remote.calls).toEqual([])
})
