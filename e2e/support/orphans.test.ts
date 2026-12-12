import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { findOrphans, stopOrphans } from './orphans.mjs'
import { processStartTime } from './run-lock.mjs'

const tmpRoot = fileURLToPath(new URL('../.tmp/', import.meta.url))

let directory: string

beforeEach(() => {
  mkdirSync(tmpRoot, { recursive: true })
  directory = mkdtempSync(join(tmpRoot, 'orphans-'))
})

afterEach(() => {
  rmSync(directory, { recursive: true, force: true })
})

describe('findOrphans', () => {
  let proc: string

  beforeEach(() => {
    proc = join(directory, 'proc')
    mkdirSync(proc)
  })

  function writeProcess(
    pid: number,
    ppid: number,
    args: string[],
    environment: string[] | null = ['POSTFUCHS_E2E_RUN_ID=beispiel-lauf'],
  ) {
    const entry = join(proc, String(pid))
    mkdirSync(entry)
    if (environment !== null)
      writeFileSync(join(entry, 'environ'), `${environment.join('\0')}\0`)
    writeFileSync(join(entry, 'cmdline'), `${args.join('\0')}\0`)
    writeFileSync(
      join(entry, 'stat'),
      `${pid} (node) S ${ppid}${' 0'.repeat(17)} 12345 0 0\n`,
    )
    symlinkSync(directory, join(entry, 'cwd'), 'dir')
  }

  it('finds a test server without a runner above it and resolves its directory', () => {
    writeProcess(71001, 1, ['node', 'parent.mjs'])
    writeProcess(71002, 71001, ['node', 'e2e/support/start-server.mjs'])

    const orphans = findOrphans({ proc })
    expect(orphans.map(({ pid }) => pid)).toEqual([71002])
    expect(orphans[0]?.directory).toBe(directory)
  })

  it('keeps a test server with a runner further up its parent chain', () => {
    writeProcess(71001, 1, ['node', 'e2e/support/run-e2e.mjs'])
    writeProcess(71002, 71001, ['node', 'parent.mjs'])
    writeProcess(71003, 71002, ['node', 'e2e/support/start-server.mjs'])

    expect(findOrphans({ proc }).map(({ pid }) => pid)).toEqual([])
  })

  it('leaves a test server alone whose start time cannot be read', () => {
    writeProcess(71001, 1, ['node', 'e2e/support/start-server.mjs'])
    writeProcess(71002, 1, ['node', 'e2e/support/start-server.mjs'])
    rmSync(join(proc, '71002', 'stat'))

    expect(findOrphans({ proc })).toEqual([
      { pid: 71001, startTime: '12345', directory },
    ])
  })

  it('finds Vite preview but leaves Vite without preview alone', () => {
    writeProcess(71001, 1, ['node', 'node_modules/vite/bin/vite.js', 'preview'])
    writeProcess(71002, 1, ['node', 'node_modules/vite/bin/vite.js'])

    expect(findOrphans({ proc }).map(({ pid }) => pid)).toEqual([71001])
  })

  it('finds a Playwright test process', () => {
    writeProcess(71001, 1, [
      'node',
      '/arbeitskopie/node_modules/@playwright/test/cli.js',
      'test',
    ])

    expect(findOrphans({ proc }).map(({ pid }) => pid)).toEqual([71001])
  })

  it('ignores test servers with a missing run ID or missing environment file', () => {
    const args = ['node', 'e2e/support/start-server.mjs']
    writeProcess(71001, 1, args, ['NODE_ENV=test'])
    writeProcess(71002, 1, args, null)

    expect(findOrphans({ proc }).map(({ pid }) => pid)).toEqual([])
  })
})

describe('stopOrphans', () => {
  it.each([
    { handler: '', signal: 'SIGTERM' },
    { handler: "process.on('SIGTERM', () => {})", signal: 'SIGKILL' },
  ])('ends its helper process with $signal', async ({ handler, signal }) => {
    const readyFile = join(directory, 'ready')
    const child = spawn(
      process.execPath,
      [
        '-e',
        `${handler}
        setTimeout(() => {}, 1800)
        require('node:fs').writeFileSync(process.argv[1], '')`,
        readyFile,
      ],
      { env: {}, stdio: 'ignore' },
    )
    const exited = once(child, 'exit')

    try {
      await Promise.race([
        expect.poll(() => existsSync(readyFile), { timeout: 1_000 }).toBe(true),
        exited.then(([code]) => {
          throw new Error(`Helper exited before it was ready (code ${code})`)
        }),
      ])
      const pid = child.pid!
      const messages: string[] = []

      const count = await stopOrphans({
        find: () => [
          { pid, startTime: processStartTime(pid), directory: '/arbeitskopie' },
        ],
        log: (message: string) => messages.push(message),
        graceMs: 300,
      })

      expect(await exited).toEqual([null, signal])
      expect(count).toBe(1)
      expect(messages).toEqual([
        expect.stringMatching(
          /Testserver eines abgebrochenen Browser-Laufs.*Prozess \d+ in \/arbeitskopie/u,
        ),
      ])
    } finally {
      if (child.exitCode === null && child.signalCode === null)
        child.kill('SIGKILL')
      await exited
    }
  })

  it('returns zero and stays quiet when there are no orphans', async () => {
    const messages: string[] = []
    const count = await stopOrphans({
      find: () => [],
      log: (message: string) => messages.push(message),
    })

    expect(count).toBe(0)
    expect(messages).toEqual([])
  })
})
