import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRunDir, removeRunDir } from './run-dirs.mjs'

// Temp files stay inside the project (e2e/.tmp is ignored by git).
const tmpRoot = fileURLToPath(new URL('../.tmp/', import.meta.url))
const host = 'pid:[4026531836]'
const sandbox = 'pid:[4026532999]'
// A process number that does not exist here.
const gone = '2000000000'

let parent: string

beforeEach(() => {
  mkdirSync(tmpRoot, { recursive: true })
  parent = mkdtempSync(join(tmpRoot, 'run-dirs-'))
})

afterEach(() => {
  rmSync(parent, { recursive: true, force: true })
})

function leftOver(name: string, namespace: string | null, ageHours = 0) {
  const directory = join(parent, name)
  mkdirSync(directory)
  if (namespace !== null)
    writeFileSync(join(directory, '.pid-namespace'), namespace)
  const time = new Date(Date.now() - ageHours * 3_600_000)
  utimesSync(directory, time, time)
  return directory
}

describe('createRunDir across PID namespaces (#178)', () => {
  it('removes a directory of an ended run from the same namespace', () => {
    const old = leftOver(gone, host)
    createRunDir(parent, { namespace: host })
    expect(existsSync(old)).toBe(false)
  })

  it('treats a directory without namespace as one of the machine', () => {
    const old = leftOver(gone, null)
    createRunDir(parent, { namespace: host })
    expect(existsSync(old)).toBe(false)
  })

  it('keeps a fresh directory of the machine, seen from a sandbox', () => {
    const fromHost = leftOver(gone, null, 3)
    createRunDir(parent, { namespace: sandbox })
    expect(existsSync(fromHost)).toBe(true)
  })

  it('keeps a fresh directory of a sandbox, seen from the machine', () => {
    const fromSandbox = leftOver(gone, sandbox, 3)
    createRunDir(parent, { namespace: host })
    expect(existsSync(fromSandbox)).toBe(true)
  })

  it('removes a directory from another namespace after a day', () => {
    const old = leftOver(gone, sandbox, 25)
    createRunDir(parent, { namespace: host })
    expect(existsSync(old)).toBe(false)
  })

  it('never takes over its own number while another namespace uses it', () => {
    const other = leftOver(String(process.pid), host, 1)
    writeFileSync(join(other, 'in-gebrauch'), 'x')
    expect(() => createRunDir(parent, { namespace: sandbox })).toThrow(
      'gehört zu einem anderen Lauf mit derselben Prozessnummer',
    )
    expect(existsSync(join(other, 'in-gebrauch'))).toBe(true)
  })

  it('reuses its own number from its own namespace', () => {
    const earlier = leftOver(String(process.pid), sandbox, 1)
    writeFileSync(join(earlier, 'alt'), 'x')
    const directory = createRunDir(parent, { namespace: sandbox })
    expect(directory).toBe(earlier)
    expect(existsSync(join(directory, 'alt'))).toBe(false)
  })

  it('records the namespace in the new directory', () => {
    const directory = createRunDir(parent, { namespace: sandbox })
    expect(directory).toBe(join(parent, String(process.pid)))
    expect(readFileSync(join(directory, '.pid-namespace'), 'utf8')).toBe(
      sandbox,
    )
  })

  it('keeps the shared caches beside the run directories', () => {
    const nodeCache = leftOver('node-compile-cache', null, 25)
    const transformCache = leftOver('transform-cache', null, 25)
    createRunDir(parent, { namespace: host })
    expect(existsSync(nodeCache)).toBe(true)
    expect(existsSync(transformCache)).toBe(true)
  })
})

describe('removeRunDir', () => {
  const notEmpty = Object.assign(new Error(), { code: 'ENOTEMPTY' })

  it('succeeds on the third attempt without a warning', async () => {
    const remove = vi
      .fn()
      .mockRejectedValueOnce(notEmpty)
      .mockRejectedValueOnce(notEmpty)
    const warnings: string[] = []

    await expect(
      removeRunDir(parent, {
        remove,
        delayMs: 0,
        warn: (message) => warnings.push(message),
      }),
    ).resolves.toBeUndefined()
    expect(remove).toHaveBeenCalledTimes(3)
    expect(warnings).toEqual([])
  })

  it('warns once after five unsuccessful attempts', async () => {
    const remove = vi.fn().mockRejectedValue(notEmpty)
    const warnings: string[] = []

    await expect(
      removeRunDir(parent, {
        remove,
        delayMs: 0,
        warn: (message) => warnings.push(message),
      }),
    ).resolves.toBeUndefined()
    expect(remove).toHaveBeenCalledTimes(5)
    expect(warnings).toEqual([
      `Der temporäre Ordner des Browser-Laufs konnte nicht vollständig gelöscht werden (ENOTEMPTY): ${parent}`,
    ])
  })

  it('throws an unexpected error after one attempt', async () => {
    const denied = Object.assign(new Error(), { code: 'EACCES' })
    const remove = vi.fn().mockRejectedValue(denied)

    await expect(removeRunDir(parent, { remove, delayMs: 0 })).rejects.toBe(
      denied,
    )
    expect(remove).toHaveBeenCalledTimes(1)
  })

  it('deletes a directory with nested files', async () => {
    const directory = join(parent, '123')
    const nested = join(directory, 'one', 'two')
    mkdirSync(nested, { recursive: true })
    writeFileSync(join(directory, 'first'), 'test')
    writeFileSync(join(nested, 'second'), 'test')

    await removeRunDir(directory, { delayMs: 0 })
    expect(existsSync(directory)).toBe(false)
  })
})
