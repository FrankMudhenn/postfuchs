import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { expect, it, vi } from 'vitest'
import { measureLargeArchive } from '../scripts/large-archive/measure.js'
import { generateLargeArchive } from '../scripts/large-archive/run.js'
import * as appModule from '../src/app.js'
import * as backupRestore from '../src/backup/restore.js'
import { openDatabase } from '../src/database.js'

const requireTools = process.env.POSTFUCHS_REQUIRE_OCR_TESTS === '1'
const hasPoppler = ['pdfinfo', 'pdftotext', 'pdftoppm'].every(
  (program) =>
    spawnSync(program, ['-v'], { stdio: 'ignore', timeout: 10_000 }).error ===
    undefined,
)

it('misst den Takt mit ausgeschalteten Diensten und lässt die Quelle unverändert', async () => {
  const work = await mkdtemp(join(tmpdir(), 'postfuchs-bestand-takt-'))
  const bestand = join(work, 'bestand')
  const bericht = join(work, 'messung.json')
  const { buildApp } = appModule
  const statuses: unknown[] = []
  const build = vi
    .spyOn(appModule, 'buildApp')
    .mockImplementation((...args) => {
      const copy = new Database(join(args[0].dataDir, 'postfuchs.sqlite'), {
        readonly: true,
        fileMustExist: true,
      })
      try {
        expect(
          copy
            .prepare(
              `SELECT encrypted_key IS NULL AS keyCleared, key_hint IS NULL AS hintCleared
                FROM ai_provider_settings WHERE provider = 'anthropic'`,
            )
            .get(),
        ).toEqual({ keyCleared: 1, hintCleared: 1 })
      } finally {
        copy.close()
      }
      const app = buildApp(...args)
      app.addHook('onClose', async () => {
        statuses.push({
          backup: app.backupService.status(),
          calendar: app.calendarService.status(),
        })
      })
      return app
    })
  try {
    vi.stubEnv('TMPDIR', work)
    await mkdir(bestand)
    for (const dir of ['db', 'archiv', 'scan', 'scan-privat'])
      await mkdir(join(bestand, dir), { mode: 0o700 })
    await writeFile(join(bestand, 'db', 'bestand.json'), '{"bis":"2026-06-30"}')
    const { sqlite } = openDatabase(join(bestand, 'db'))
    try {
      sqlite.exec(`
        INSERT INTO user_account (username, password_hash, display_name)
        VALUES ('probe', 'unbenutzt', 'Probe');
        INSERT INTO ai_provider_settings (provider, encrypted_key, key_hint)
        VALUES ('anthropic', 'synthetischer-testwert', 'wert');
        INSERT INTO backup_settings (
          id, enabled, target, webdav_host, webdav_port, webdav_encryption,
          webdav_path, webdav_username, webdav_password_encrypted, updated_at
        ) VALUES (
          1, 1, 'webdav', 'example.org', 80, 'none',
          '/sicherung', 'probe', 'unbenutzt', '2026-06-29'
        );
        INSERT INTO calendar_settings
          (id, installation_key, enabled, server_url, calendar_url, updated_at)
        VALUES (1, 'probe', 1, 'https://example.org', 'https://example.org/kalender/', '2026-06-29');
      `)
    } finally {
      sqlite.close()
    }
    const before = await files(bestand)

    const report = await measureLargeArchive({
      bestand,
      bericht,
      teile: ['takt'],
    })

    expect(report.parts).toEqual(['takt'])
    expect(report.ticks?.backup).toEqual({
      ms: expect.any(Number),
      nextAttemptAt: null,
    })
    expect(statuses).toMatchObject([
      {
        backup: { enabled: false, running: null, lastRun: null },
        calendar: { enabled: false, errorAt: null, lastSuccessAt: null },
      },
    ])
    expect(await files(bestand)).toEqual(before)
  } finally {
    build.mockRestore()
    vi.unstubAllEnvs()
    await rm(work, { recursive: true, force: true })
  }
})

async function files(root: string, dir = '') {
  const snapshot: { path: string; bytes: number; sha256: string }[] = []
  const entries = await readdir(join(root, dir), { withFileTypes: true })
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) snapshot.push(...(await files(root, path)))
    else {
      const data = await readFile(join(root, path))
      snapshot.push({
        path,
        bytes: data.length,
        sha256: createHash('sha256').update(data).digest('hex'),
      })
    }
  }
  return snapshot
}

function addCollectiveTransfer(sqlite: Database.Database) {
  // This small archive has too few payments to guarantee a collective transfer.
  sqlite.transaction(() => {
    const payments = sqlite
      .prepare<[], { id: number; sender: number; amount: number }>(
        `
        SELECT p.id, d.sender_id AS sender, p.amount_cents AS amount
        FROM payment p JOIN document d ON d.id = p.document_id
        WHERE p.status = 'bezahlt' AND d.deleted_at IS NULL AND d.sender_id = (
          SELECT d.sender_id FROM payment p JOIN document d ON d.id = p.document_id
          WHERE p.status = 'bezahlt' AND d.deleted_at IS NULL AND d.sender_id IS NOT NULL
          GROUP BY d.sender_id HAVING count(*) >= 2 ORDER BY d.sender_id LIMIT 1
        )
        ORDER BY p.id LIMIT 2
      `,
      )
      .all()
    expect(payments).toHaveLength(2)
    const [first, second] = payments
    const transfer = sqlite
      .prepare(
        `
        INSERT INTO transfer (amount_cents, sender_id, created_at, paid_at)
        VALUES (?, ?, '2026-06-29T18:00:00.000Z', '2026-06-29')
      `,
      )
      .run(first!.amount + second!.amount, first!.sender).lastInsertRowid
    sqlite
      .prepare('UPDATE payment SET transfer_id = ? WHERE id IN (?, ?)')
      .run(transfer, first!.id, second!.id)
  })()
}

function trashedLetters(sqlite: Database.Database) {
  return sqlite
    .prepare<[], number>(
      'SELECT id FROM document WHERE deleted_at IS NOT NULL ORDER BY id',
    )
    .pluck()
    .all()
}

it.skipIf(!hasPoppler && !requireTools)(
  'misst alle Teile, stellt 50 Briefe wieder her und lässt die Quelle unverändert',
  async () => {
    const work = await mkdtemp(join(tmpdir(), 'postfuchs-bestand-messprobe-'))
    const { restoreBackup } = backupRestore
    let restoredTrash: number[] = []
    const restore = vi
      .spyOn(backupRestore, 'restoreBackup')
      .mockImplementation(async (options) => {
        const result = await restoreBackup(options)
        const sqlite = new Database(join(options.dataDir, 'postfuchs.sqlite'), {
          readonly: true,
          fileMustExist: true,
        })
        try {
          restoredTrash = trashedLetters(sqlite)
        } finally {
          sqlite.close()
        }
        return result
      })
    try {
      vi.stubEnv('TMPDIR', work)
      const bestand = join(work, 'bestand')
      const bericht = join(work, 'messung.json')
      await generateLargeArchive({
        ziel: bestand,
        briefe: 50,
        absender: 8,
        jahre: 5,
        zahlungen: 25,
        vertraege: 5,
        bis: '2030-06-30',
        seed: 7,
        benutzer: 'probe',
        passwort: randomBytes(24).toString('hex'),
      })
      const fixture = new Database(join(bestand, 'db', 'postfuchs.sqlite'))
      let originalTrash: number[]
      try {
        addCollectiveTransfer(fixture)
        originalTrash = trashedLetters(fixture)
      } finally {
        fixture.close()
      }
      const before = await files(bestand)

      const report = await measureLargeArchive({
        bestand,
        bericht,
        wiederholungen: 1,
        teile: ['api', 'plaene', 'start', 'takt', 'sicherung'],
      })

      expect(await files(bestand)).toEqual(before)
      expect(report.day).toBe('2030-06-30')
      expect(report.api?.unavailable).toEqual([])
      expect(
        report.api?.requests.map(({ name, status }) => [name, status]),
      ).toEqual([
        ['Zahlungen und Aufgaben: offen', 200],
        ['Zahlungen: erledigt', 200],
        ['Zahlungen: Absender', 200],
        ['Zahlungen: Zeitraum', 200],
        ['Zahlungen: erledigt mit Filtern', 200],
        ['Zahlungen: Sortierung frist-ab', 200],
        ['Zahlungen: Sortierung briefdatum-ab', 200],
        ['Zahlungen: Sortierung briefdatum-auf', 200],
        ['Zurückstellen: Auswahl', 200],
        ['Aufgaben: Briefe mit offenen Aufgaben', 200],
        ['Sitzung', 200],
        ['KI-Einstellungen', 200],
        ['Eingang', 200],
        ['Speicher', 200],
        ['Sicherungsstatus', 200],
        ['Kalenderstatus', 200],
        ['Systemstatus', 200],
        ['Regal', 200],
        ['Regal: Vorschläge', 200],
        ['Ablage: Eingangskorb', 200],
        ['Ablage: Seite 1', 200],
        ['Ablage: Seite 2', 200],
        ['Ablage: Seite 3', 200],
        ['Ablage: letzte Seite', 200],
        ['Ablage: größter Ordner', 200],
        ['Ablage: Jahr', 200],
        ['Ablage: häufigster Absender', 200],
        ['Suche: häufiges Wort', 200],
        ['Suche: seltenes Wort', 200],
        ['Suche: zwei Wörter', 200],
        ['Suche: Rechnungsnummer', 200],
        ['Ablage: Absendersuche', 200],
        ['Ablage: Filter', 200],
        ['Ablage: Vorgangsauswahl', 200],
        ['Absenderliste', 200],
        ['Häufigster Absender', 200],
        ['Vertragsliste', 200],
        ['Vertrag', 200],
        ['Brief im längsten Vorgang', 200],
        ['Briefverlauf', 200],
        ['Vorgangsverlauf', 200],
        ['Ankerbrief', 200],
        ['Ankerbrief: Verlauf', 200],
        ['Offene Zahlung', 200],
        ['Zahlungsverlauf', 200],
        ['Zahlung in Sammelüberweisung', 200],
        ['Sammelüberweisung', 200],
        ['Papierkorb', 200],
        ['KI-Kosten', 200],
      ])
      expect(
        Object.fromEntries(
          report
            .api!.requests.filter(
              ({ name }) =>
                name.startsWith('Ablage: Seite') ||
                name === 'Ablage: letzte Seite',
            )
            .map(({ name, route }) => [name, route]),
        ),
      ).toEqual({
        'Ablage: Seite 1': '/api/documents',
        'Ablage: Seite 2': '/api/documents?seite=2',
        'Ablage: Seite 3': '/api/documents?seite=3',
        // 50 letters fit on one page.
        'Ablage: letzte Seite': '/api/documents?seite=1',
      })
      expect(
        report.api?.requests.find(
          ({ name }) => name === 'Suche: Rechnungsnummer',
        ),
      ).toMatchObject({
        route: '/api/documents?q=SL-2027-0417',
        counts: { items: 1 },
      })
      expect(
        report.api?.requests.find(({ name }) => name === 'Sammelüberweisung')
          ?.counts,
      ).toMatchObject({ payments: 2 })
      expect(report.plans?.top).toHaveLength(30)
      expect(report.plans?.top.every((plan) => 'rows' in plan)).toBe(true)
      expect(report.start?.buildAppMs).toHaveLength(3)
      expect(report.ticks?.analysis).toMatchObject({ waiting: 1, processed: 0 })
      expect(report.ticks?.ingestion.foldersRead).toBe(2)
      expect(report.backup?.runs.map(({ status }) => status)).toEqual([
        'success',
        'success',
        'success',
      ])
      expect(report.backup?.restore).toMatchObject({
        documents: 50,
      })
      expect(restoredTrash).toEqual(expect.arrayContaining(originalTrash))
      expect(
        restoredTrash.filter((id) => !originalTrash.includes(id)),
      ).toHaveLength(1)
      const json = JSON.parse(await readFile(bericht, 'utf8')) as unknown
      expect(json).toMatchObject({
        day: '2030-06-30',
        backup: { restore: { documents: 50 } },
      })
    } finally {
      restore.mockRestore()
      vi.unstubAllEnvs()
      await rm(work, { recursive: true, force: true })
    }
  },
  // CI machines need four to six times as long as a workstation.
  240_000,
)
