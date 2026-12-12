import { spawn } from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { readdir, symlink, writeFile } from 'node:fs/promises'
import { createServer, type AddressInfo } from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it, onTestFinished, vi } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { prepareHandover } from '../src/ingestion/handover.js'
import { tempEnvironment } from './fixtures.js'

// A second file system cannot be mounted in a test. The stand-in for node:fs
// passes every call through and only lets a chosen rename fail with EXDEV,
// which is what the kernel reports for a rename across file systems.
const hooks = vi.hoisted(() => ({
  crossDevice: undefined as undefined | ((to: string) => boolean),
  otherDevice: undefined as undefined | ((path: string) => boolean),
  beforeRename: undefined as undefined | ((to: string) => void),
  // An I/O error for the open handle of one path, and the paths closed.
  failFstat: undefined as undefined | ((path: string) => boolean),
  failClose: undefined as undefined | ((path: string) => boolean),
  closed: [] as string[],
  // What each descriptor was opened for, kept after closing it.
  opened: new Map<number, string>(),
}))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  const otherDevice = <T extends { dev: number | bigint }>(stat: T): T =>
    Object.assign(
      Object.create(Object.getPrototypeOf(stat) as object) as T,
      stat,
      {
        dev: typeof stat.dev === 'bigint' ? stat.dev + 1n : stat.dev + 1,
      },
    )
  return {
    ...actual,
    renameSync: (from: string, to: string) => {
      hooks.beforeRename?.(String(to))
      if (hooks.crossDevice?.(String(to)))
        throw Object.assign(new Error('cross-device link'), { code: 'EXDEV' })
      return actual.renameSync(from, to)
    },
    // Reports a different device for one path, as for a folder mounted there,
    // whether it is looked at by name or through an open handle.
    lstatSync: (...args: Parameters<typeof actual.lstatSync>) => {
      const stat = actual.lstatSync(...args)
      if (!stat || !hooks.otherDevice?.(String(args[0]))) return stat
      return otherDevice(stat)
    },
    fstatSync: (...args: Parameters<typeof actual.fstatSync>) => {
      const path = actual.readlinkSync(`/proc/self/fd/${args[0]}`)
      if (hooks.failFstat?.(path))
        throw Object.assign(new Error('i/o error'), { code: 'EIO' })
      const stat = actual.fstatSync(...args)
      if (!hooks.otherDevice?.(path)) return stat
      return otherDevice(stat)
    },
    openSync: (...args: Parameters<typeof actual.openSync>) => {
      const fd = actual.openSync(...args)
      hooks.opened.set(fd, actual.readlinkSync(`/proc/self/fd/${fd}`))
      return fd
    },
    closeSync: (fd: number) => {
      // A second close of the same descriptor counts for its folder too.
      const path = hooks.opened.get(fd) ?? ''
      hooks.closed.push(path)
      actual.closeSync(fd)
      if (hooks.failClose?.(path))
        throw Object.assign(new Error('i/o error'), { code: 'EIO' })
    },
  }
})

it('creates both handover folders at startup and leaves no test files behind', async () => {
  const config = loadConfig(tempEnvironment())
  const app = buildApp(config)
  onTestFinished(() => app.close())
  for (const directory of [config.scanDir, config.scanPrivateDir]) {
    expect(await readdir(directory)).toEqual(['.postfuchs-uebergabe'])
    expect(await readdir(join(directory, '.postfuchs-uebergabe'))).toEqual([])
  }
})

it('refuses to start when a folder of PostFuchs is mounted on another file system in place of the handover folder', async () => {
  const config = loadConfig(tempEnvironment())
  const handover = join(config.scanPrivateDir, '.postfuchs-uebergabe')
  hooks.otherDevice = (path) => path === handover
  try {
    expect(() => buildApp(config)).toThrow(
      'Der Übergabebereich „.postfuchs-uebergabe“ in POSTFUCHS_SCAN_PRIVATE_DIR liegt auf einem anderen Dateisystem als der Scan-Ordner. PostFuchs kann Scans so nicht sicher übernehmen. Bitte unter „.postfuchs-uebergabe“ nichts einhängen.',
    )
  } finally {
    hooks.otherDevice = undefined
  }
  expect(await readdir(config.scanPrivateDir)).toEqual(['.postfuchs-uebergabe'])
  expect(await readdir(handover)).toEqual([])

  // The failed start released the archive lock.
  const app = buildApp(config)
  await app.close()
})

it('only reports a failed probe across file systems, which a swapped folder can also cause, and keeps running', async () => {
  const config = loadConfig(tempEnvironment())
  const handover = join(config.scanDir, '.postfuchs-uebergabe')
  // The probe is renamed into the opened handover folder (a /proc path).
  hooks.crossDevice = (to) =>
    to.includes('/pruefung-') && realpathSync(dirname(to)) === handover
  try {
    expect(
      prepareHandover([
        { variable: 'POSTFUCHS_SCAN_DIR', path: config.scanDir },
        { variable: 'POSTFUCHS_SCAN_PRIVATE_DIR', path: config.scanPrivateDir },
      ]).map(({ message }) => message),
    ).toEqual([
      'Der Übergabebereich „.postfuchs-uebergabe“ in POSTFUCHS_SCAN_DIR liegt auf einem anderen Dateisystem als der Scan-Ordner. PostFuchs kann Scans so nicht sicher übernehmen. Bitte unter „.postfuchs-uebergabe“ nichts einhängen.',
    ])
    const app = buildApp(config)
    await app.close()
  } finally {
    hooks.crossDevice = undefined
  }
  // Only the probe file PostFuchs created was cleaned up.
  expect(await readdir(config.scanDir)).toEqual(['.postfuchs-uebergabe'])
  expect(await readdir(handover)).toEqual([])
})

async function freePort() {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  await new Promise((resolve) => server.close(resolve))
  return port
}

it.each(['a link', 'a file', 'a folder open to other users'])(
  'keeps the server running with %s in place of a handover folder, reports it clearly and leaves it alone',
  async (kind) => {
    const environment = tempEnvironment()
    const config = loadConfig(environment)
    const handover = join(config.scanDir, '.postfuchs-uebergabe')
    const target = join(dirname(config.scanDir), 'fremd')
    mkdirSync(target, { mode: 0o700 })
    if (kind === 'a link') await symlink(target, handover)
    else if (kind === 'a file') await writeFile(handover, 'Kein Ordner')
    else {
      mkdirSync(handover)
      chmodSync(handover, 0o777)
    }

    const port = await freePort()
    const entry = fileURLToPath(new URL('../src/index.ts', import.meta.url))
    const server = spawn(process.execPath, ['--import', 'tsx', entry], {
      env: {
        ...environment,
        LOG_LEVEL: 'error',
        POSTFUCHS_PORT: String(port),
        TMPDIR: process.env.TMPDIR,
      },
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const exited = new Promise((resolve) => server.once('exit', resolve))
    onTestFinished(async () => {
      server.kill('SIGKILL')
      await exited
    })
    let output = ''
    server.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString()
    })

    // The rest of PostFuchs (e.g. the archive in the browser) stays available.
    await vi.waitFor(
      async () => {
        const response = await fetch(`http://127.0.0.1:${port}/api/status`)
        expect(response.status).toBe(200)
      },
      { interval: 100, timeout: 15_000 },
    )
    const reports = output
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { code?: string; msg?: string })
      .filter(({ code }) => code === 'HANDOVER_DIR_INVALID')
    expect(reports.map(({ msg }) => msg)).toEqual([
      'Der Übergabebereich „.postfuchs-uebergabe“ in POSTFUCHS_SCAN_DIR konnte nicht eingerichtet werden. PostFuchs übernimmt aus diesem Ordner keine Scans, bis das behoben ist. Bitte prüfen, ob PostFuchs im Scan-Ordner Ordner anlegen darf und ob dort schon eine fremde Datei, ein fremder Ordner oder eine Verknüpfung mit diesem Namen liegt. Der Scan-Ordner muss auf einem Dateisystem mit echten Benutzerrechten liegen, zum Beispiel auf der lokalen Platte; ein Netzlaufwerk mit fest eingestellten Rechten genügt nicht.',
    ])
    server.kill('SIGTERM')
    await exited

    // Nothing was written through the link or into the foreign entry, and
    // open rights were not silently repaired.
    expect(await readdir(config.scanDir)).toEqual(['.postfuchs-uebergabe'])
    expect(await readdir(target)).toEqual([])
    if (kind === 'a folder open to other users') {
      expect(await readdir(handover)).toEqual([])
      expect(statSync(handover).mode & 0o777).toBe(0o777)
    }
  },
  30_000,
)

it('puts the start-up probe into the checked handover folder, even if its name is swapped for a link meanwhile', () => {
  const environment = tempEnvironment()
  const scanDir = environment.POSTFUCHS_SCAN_DIR
  const handover = join(scanDir, '.postfuchs-uebergabe')
  mkdirSync(handover, { mode: 0o700 })
  // Where the link points: a file, so a probe sent there by name fails
  // (also for root, unlike a folder without write permission).
  const elsewhere = join(dirname(scanDir), 'woanders')
  writeFileSync(elsewhere, 'Erfunden')
  const aside = join(dirname(scanDir), 'beiseite')
  let swapped = false
  hooks.beforeRename = (to) => {
    if (swapped || !to.includes('pruefung-')) return
    swapped = true
    renameSync(handover, aside)
    symlinkSync(elsewhere, handover)
  }
  try {
    expect(
      prepareHandover([{ variable: 'POSTFUCHS_SCAN_DIR', path: scanDir }]),
    ).toEqual([])
  } finally {
    hooks.beforeRename = undefined
  }
  expect(swapped).toBe(true)
  // The probe went into the checked folder and was removed again.
  expect(readdirSync(aside)).toEqual([])
  expect(readFileSync(elsewhere, 'utf8')).toBe('Erfunden')
  expect(readdirSync(scanDir)).toEqual(['.postfuchs-uebergabe'])
})

it.each(['reading its details', 'closing it'])(
  'reports a handover folder that fails while %s for that folder only, closes it once and checks the next folder',
  async (moment) => {
    const config = loadConfig(tempEnvironment())
    const handover = join(config.scanDir, '.postfuchs-uebergabe')
    mkdirSync(handover, { mode: 0o700 })
    const checked = realpathSync(handover)
    const fails = (path: string) => path === checked
    if (moment === 'reading its details') hooks.failFstat = fails
    else hooks.failClose = fails
    hooks.closed = []
    try {
      expect(
        prepareHandover([
          { variable: 'POSTFUCHS_SCAN_DIR', path: config.scanDir },
          {
            variable: 'POSTFUCHS_SCAN_PRIVATE_DIR',
            path: config.scanPrivateDir,
          },
        ]).map(({ message }) => message),
      ).toEqual([
        'Der Übergabebereich „.postfuchs-uebergabe“ in POSTFUCHS_SCAN_DIR konnte nicht eingerichtet werden. PostFuchs übernimmt aus diesem Ordner keine Scans, bis das behoben ist. Bitte prüfen, ob PostFuchs im Scan-Ordner Ordner anlegen darf und ob dort schon eine fremde Datei, ein fremder Ordner oder eine Verknüpfung mit diesem Namen liegt. Der Scan-Ordner muss auf einem Dateisystem mit echten Benutzerrechten liegen, zum Beispiel auf der lokalen Platte; ein Netzlaufwerk mit fest eingestellten Rechten genügt nicht.',
      ])
      expect(hooks.closed.filter((path) => path === checked)).toHaveLength(1)
    } finally {
      hooks.failFstat = undefined
      hooks.failClose = undefined
    }
    // The next folder was checked; no probe file was left anywhere.
    expect(readdirSync(config.scanPrivateDir)).toEqual(['.postfuchs-uebergabe'])
    expect(
      readdirSync(join(config.scanPrivateDir, '.postfuchs-uebergabe')),
    ).toEqual([])
    expect(readdirSync(config.scanDir)).toEqual(['.postfuchs-uebergabe'])
    expect(readdirSync(handover)).toEqual([])
  },
)
