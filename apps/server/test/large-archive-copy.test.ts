import {
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  archiveMeasurementPaths,
  copyClosedArchive,
} from '../scripts/large-archive/measure-copy.js'

async function withSource(
  run: (source: string, work: string) => Promise<void>,
) {
  const work = await mkdtemp(join(tmpdir(), 'postfuchs-bestand-kopie-'))
  const source = join(work, 'quelle')
  try {
    await mkdir(join(source, 'db'), { recursive: true })
    await writeFile(join(source, 'db', 'postfuchs.sqlite'), 'Datenbank')
    await run(source, work)
    expect(await readFile(join(source, 'db', 'postfuchs.sqlite'), 'utf8')).toBe(
      'Datenbank',
    )
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

it('lehnt eine Verknüpfung im Bestand vor dem Anlegen des Ziels ab', async () => {
  await withSource(async (source, work) => {
    const entry = join(source, 'db', 'verknuepfung')
    await symlink('postfuchs.sqlite', entry)

    await expect(
      copyClosedArchive(source, join(work, 'kopie')),
    ).rejects.toThrow(
      'Der Bestand enthält eine Verknüpfung oder eine besondere Datei.',
    )
    expect(await readdir(work)).toEqual(['quelle'])
    expect((await readdir(join(source, 'db'))).sort()).toEqual([
      'postfuchs.sqlite',
      'verknuepfung',
    ])
    expect(await readlink(entry)).toBe('postfuchs.sqlite')
  })
})

it('lehnt einen Bestand mit SQLite-WAL vor dem Anlegen des Ziels ab', async () => {
  await withSource(async (source, work) => {
    const wal = join(source, 'db', 'postfuchs.sqlite-wal')
    await writeFile(wal, 'Nebendatei')

    await expect(
      copyClosedArchive(source, join(work, 'kopie')),
    ).rejects.toThrow(
      'Schließe PostFuchs für diesen Bestand vor der Messung. Die Datenbank muss ohne SQLite-Nebendateien vorliegen.',
    )
    expect(await readdir(work)).toEqual(['quelle'])
    expect((await readdir(join(source, 'db'))).sort()).toEqual([
      'postfuchs.sqlite',
      'postfuchs.sqlite-wal',
    ])
    expect(await readFile(wal, 'utf8')).toBe('Nebendatei')
  })
})

it.each(['Bericht', 'Arbeitskopie'])(
  'lehnt den Pfad für %s innerhalb des Quellbestands ab',
  async (entry) => {
    await withSource(async (source, work) => {
      const nested = join(source, 'db')
      const report = join(entry === 'Bericht' ? nested : work, 'bericht.json')
      const temp = entry === 'Arbeitskopie' ? nested : work

      await expect(
        archiveMeasurementPaths(source, report, temp),
      ).rejects.toThrow(
        'Bericht und temporäre Arbeitskopie müssen außerhalb des Quellbestands liegen.',
      )
      expect(await readdir(work)).toEqual(['quelle'])
      expect(await readdir(source)).toEqual(['db'])
      expect(await readdir(nested)).toEqual(['postfuchs.sqlite'])
    })
  },
)

it.each(['', 'relativ', 'fehlt', 'datei'])(
  'verlangt für TMPDIR ein vorhandenes absolutes Verzeichnis (%j)',
  async (entry) => {
    await withSource(async (source, work) => {
      const file = join(work, 'datei')
      await writeFile(file, 'Kein Verzeichnis')
      const temp = ['fehlt', 'datei'].includes(entry)
        ? join(work, entry)
        : entry

      await expect(
        archiveMeasurementPaths(source, join(work, 'bericht.json'), temp),
      ).rejects.toThrow(
        'Setze TMPDIR auf ein vorhandenes absolutes Verzeichnis für die Arbeitskopie.',
      )
      expect((await readdir(work)).sort()).toEqual(['datei', 'quelle'])
    })
  },
)
