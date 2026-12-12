import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  aiSettingsSchema,
  documentDetailSchema,
  documentListResponseSchema,
  isValidIban,
} from '@postfuchs/shared'
import { expect, it } from 'vitest'
import {
  ArchiveError,
  generateLargeArchive,
  noProviderNetwork,
} from '../scripts/large-archive/run.js'
import { createWorld } from '../scripts/large-archive/world.js'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { apiClient } from './api-client.js'

const options = {
  briefe: 60,
  absender: 12,
  jahre: 4,
  zahlungen: 25,
  vertraege: 5,
  seed: 7,
  bis: '2026-06-30',
}
const account = { username: 'probe', password: randomBytes(24).toString('hex') }
const requireTools = process.env.POSTFUCHS_REQUIRE_OCR_TESTS === '1'
const hasPoppler = ['pdfinfo', 'pdftotext', 'pdftoppm'].every(
  (program) =>
    spawnSync(program, ['-v'], { stdio: 'ignore', timeout: 10_000 }).error ===
    undefined,
)

async function withTarget(run: (target: string) => Promise<void>) {
  const target = await mkdtemp(join(tmpdir(), 'postfuchs-bestand-'))
  try {
    await run(target)
  } finally {
    await rm(target, { recursive: true, force: true })
  }
}

it.skipIf(!hasPoppler && !requireTools)(
  'füllt einen Bestand über die Serverabläufe und findet die Ankerbriefe',
  async () => {
    await withTarget(async (target) => {
      await generateLargeArchive({
        ...options,
        ziel: target,
        benutzer: account.username,
        passwort: account.password,
      })
      expect((await readdir(target)).sort()).toEqual([
        'archiv',
        'db',
        'scan',
        'scan-privat',
      ])

      const config = loadConfig({
        NODE_ENV: 'production',
        LOG_LEVEL: 'silent',
        POSTFUCHS_SCAN_DIR: join(target, 'scan'),
        POSTFUCHS_SCAN_PRIVATE_DIR: join(target, 'scan-privat'),
        POSTFUCHS_ARCHIVE_DIR: join(target, 'archiv'),
        POSTFUCHS_DATA_DIR: join(target, 'db'),
      })
      const database = openDatabase(config.dataDir)
      let anchorId: number
      let collectionId: number
      try {
        const count = (sql: string) =>
          database.sqlite.prepare<[], number>(sql).pluck().get()
        expect(count('SELECT count(*) FROM document')).toBe(options.briefe)
        expect(
          count('SELECT count(*) FROM document WHERE deleted_at IS NOT NULL'),
        ).toBeGreaterThan(0)
        expect(
          count("SELECT count(*) FROM document WHERE source = 'privat'"),
        ).toBeGreaterThan(0)
        expect(
          count(`SELECT count(*) FROM document d WHERE d.source = 'privat'
        AND (d.analysis_status <> 'skipped' OR d.analyzed_at IS NOT NULL
          OR EXISTS (SELECT 1 FROM analysis_run r WHERE r.document_id = d.id))`),
        ).toBe(0)
        expect(
          count(`SELECT count(*) FROM document
            WHERE source <> 'privat' AND analysis_status = 'pending'
              AND deleted_at IS NULL`),
        ).toBeGreaterThan(0)
        expect(
          count(`SELECT count(*) FROM document d
            WHERE d.source <> 'privat' AND (
              SELECT count(*) FROM analysis_run r WHERE r.document_id = d.id
            ) <> CASE WHEN d.analysis_status = 'pending' THEN 0 ELSE 1 END`),
        ).toBe(0)
        expect(
          count(
            'SELECT count(*) FROM ai_provider_settings WHERE encrypted_key IS NOT NULL',
          ),
        ).toBe(0)
        expect(count('SELECT count(*) FROM user_account')).toBe(1)
        expect(count('SELECT count(*) FROM contract')).toBe(options.vertraege)
        const row = database.sqlite
          .prepare<
            [string],
            {
              id: number
              sender: string
              letter_date: string
              original_path: string
              page_count: number
            }
          >(
            `SELECT d.id, s.name AS sender, d.letter_date, d.original_path, d.page_count
              FROM document d JOIN sender s ON s.id = d.sender_id
              WHERE d.invoice_number = ?`,
          )
          .get('SL-2023-0417')!
        expect(row).toBeDefined()
        anchorId = row.id
        expect(row.sender).toBe('Stadtwerke Lindenbrück')
        expect(row.letter_date).toMatch(/^2023-04-\d{2}$/u)
        expect(row.page_count).toBe(2)
        const archive = join(config.archiveDir, row.original_path, '..')
        expect((await stat(archive)).mode & 0o777).toBe(0o700)
        expect((await stat(join(archive, 'original.pdf'))).mode & 0o777).toBe(
          0o600,
        )
        expect((await readdir(archive)).sort()).toEqual([
          'durchsuchbar.pdf',
          'original.pdf',
          'seiten',
        ])
        const pages = await readdir(join(archive, 'seiten'), {
          withFileTypes: true,
        })
        expect(pages).toHaveLength(2)
        expect(
          pages.every((page) => page.isFile() && page.name.endsWith('.jpg')),
        ).toBe(true)

        const collection = database.sqlite
          .prepare<[], { id: number; case_id: number }>(
            `SELECT d.id, p.case_id FROM payment p
              JOIN document d ON d.id = p.document_id AND d.case_id = p.case_id
              JOIN sender s ON s.id = d.sender_id
              WHERE d.doc_type = 'mahnung' AND p.dunning_level = 3
                AND s.kind = 'inkasso_anwalt'`,
          )
          .get()!
        expect(collection).toBeDefined()
        collectionId = collection.id
        const chain = database.sqlite
          .prepare<[number], { type: string; level: number }>(
            `SELECT d.doc_type AS type, p.dunning_level AS level FROM payment p
              JOIN document d ON d.id = p.document_id AND d.case_id = p.case_id
              WHERE p.case_id = ? ORDER BY p.dunning_level`,
          )
          .all(collection.case_id)
        expect(chain).toEqual([
          { type: 'rechnung', level: 0 },
          { type: 'mahnung', level: 1 },
          { type: 'mahnung', level: 2 },
          { type: 'mahnung', level: 3 },
        ])
        expect(
          database.sqlite
            .prepare<[string, string], number>(
              `SELECT count(*) FROM contract WHERE end_date > ?
                AND end_date <= date(?, '+60 days')
                AND trim(notice_period) <> '' AND ended_on IS NULL`,
            )
            .pluck()
            .get(options.bis, options.bis),
        ).toBeGreaterThan(0)
        expect(
          count(`SELECT count(*) FROM (
            SELECT t.id FROM transfer t JOIN payment p ON p.transfer_id = t.id
              WHERE p.status = 'bezahlt' GROUP BY t.id HAVING count(*) >= 2
          )`),
        ).toBeGreaterThan(0)
      } finally {
        database.sqlite.close()
      }

      const app = buildApp(config, undefined, {
        now: () => new Date(`${options.bis}T18:00:00Z`),
        webRoot: config.scanDir,
        analysis: { start: false, fetch: noProviderNetwork },
      })
      try {
        const { send, session } = apiClient(app)
        await session()
        expect(
          (await send('POST', '/api/auth/login', account)).statusCode,
        ).toBe(200)
        expect((await session()).account?.username).toBe('probe')

        const search = await send(
          'GET',
          `/api/documents?q=${encodeURIComponent('Jahresabrechnung Strom')}`,
        )
        expect(search.statusCode).toBe(200)
        const anchor = documentListResponseSchema
          .parse(search.json<unknown>())
          .items.find((item) => item.id === anchorId)
        expect(anchor).toBeDefined()

        const chainResponse = await send(
          'GET',
          `/api/documents/${collectionId}`,
        )
        expect(chainResponse.statusCode).toBe(200)
        const collection = documentDetailSchema.parse(
          chainResponse.json<unknown>(),
        )
        expect(collection.onBehalf?.creditorCaseFound).toBe(true)
        expect(collection.case?.documents).toHaveLength(4)

        const response = await send('GET', '/api/settings/ai')
        expect(response.statusCode).toBe(200)
        const settings = aiSettingsSchema.parse(response.json<unknown>())
        expect(settings.analysis.automatic).toBe(false)
        expect(settings.providers.anthropic.keySource).toBeNull()
        expect(settings.providers.openai.keySource).toBeNull()
      } finally {
        await app.close()
      }
    })
  },
  // CI machines need four to six times as long as a workstation.
  180_000,
)

it('lässt ein nicht leeres Ziel vollständig unverändert', async () => {
  await withTarget(async (target) => {
    const existing = join(target, 'vorhanden.txt')
    await writeFile(existing, 'Erhaltener Inhalt')
    await expect(
      generateLargeArchive({
        ...options,
        ziel: target,
        benutzer: account.username,
        passwort: account.password,
      }),
    ).rejects.toThrow('Das Ziel muss fehlen oder ein leeres Verzeichnis sein.')
    expect(await readdir(target)).toEqual(['vorhanden.txt'])
    expect(await readFile(existing, 'utf8')).toBe('Erhaltener Inhalt')
  })
})

it('lehnt zu viele Zahlungen ab, bevor das Ziel angelegt wird', async () => {
  await withTarget(async (parent) => {
    await expect(
      generateLargeArchive({
        ...options,
        briefe: 1,
        absender: 1,
        jahre: 1,
        zahlungen: 10,
        vertraege: 0,
        ziel: join(parent, 'bestand'),
        benutzer: account.username,
        passwort: account.password,
      }),
    ).rejects.toMatchObject({
      constructor: ArchiveError,
      message:
        'Mit 1 Brief lässt sich höchstens 1 Zahlung erzeugen (verlangt: 10). Erhöhe --briefe oder senke --zahlungen.',
    })
    expect(await readdir(parent)).toEqual([])
  })
})

it('lehnt zu viele Verträge ab und lässt das Ziel leer', async () => {
  await withTarget(async (target) => {
    await expect(
      generateLargeArchive({
        ...options,
        briefe: 1,
        absender: 1,
        jahre: 1,
        zahlungen: 0,
        vertraege: 10,
        ziel: target,
        benutzer: account.username,
        passwort: account.password,
      }),
    ).rejects.toMatchObject({
      constructor: ArchiveError,
      message:
        'Mit 1 Brief lässt sich höchstens 1 Vertrag erzeugen (verlangt: 10). Erhöhe --briefe oder senke --vertraege.',
    })
    expect(await readdir(target)).toEqual([])
  })
})

it('lehnt zu viele Absender ab, bevor das Ziel angelegt wird', async () => {
  await withTarget(async (parent) => {
    await expect(
      generateLargeArchive({
        ...options,
        briefe: 10,
        absender: 10,
        zahlungen: 0,
        vertraege: 0,
        ziel: join(parent, 'bestand'),
        benutzer: account.username,
        passwort: account.password,
      }),
    ).rejects.toMatchObject({
      constructor: ArchiveError,
      message:
        'Mit 10 Briefen lassen sich höchstens 9 Absender erzeugen (verlangt: 10). Erhöhe --briefe oder senke --absender.',
    })
    expect(await readdir(parent)).toEqual([])
  })
})

it.skipIf(!hasPoppler && !requireTools)(
  'meldet ein unvollständiges Ziel und lässt es zur Prüfung stehen',
  async () => {
    await withTarget(async (target) => {
      await expect(
        generateLargeArchive({
          ...options,
          briefe: 1,
          absender: 1,
          jahre: 1,
          zahlungen: 0,
          vertraege: 0,
          ziel: target,
          benutzer: account.username,
          passwort: account.password,
          onProgress: () => {
            throw new ArchiveError('Erzeugung fehlgeschlagen.')
          },
        }),
      ).rejects.toThrow(
        'Erzeugung fehlgeschlagen. Der Zielordner ist unvollständig; lösche ihn, bevor du es erneut versuchst.',
      )
      expect((await readdir(target)).sort()).toEqual([
        'archiv',
        'db',
        'scan',
        'scan-privat',
      ])
    })
  },
)

it('erzeugt dieselbe Welt für dieselben Optionen und eine andere für einen anderen Seed', () => {
  const world = createWorld(options)
  const snapshot = JSON.stringify(world)
  expect(JSON.stringify(createWorld(options))).toBe(snapshot)
  expect(JSON.stringify(createWorld({ ...options, seed: 8 }))).not.toBe(
    snapshot,
  )

  const letters = world.days.flatMap(({ letters }) => letters)
  expect(letters).toHaveLength(60)
  expect(world.senders).toHaveLength(12)
  expect(letters.filter(({ extraction }) => extraction?.contract)).toHaveLength(
    5,
  )
  const anchor = letters.find(({ key }) => key === 'B-000001')
  expect(anchor?.pages).toHaveLength(2)
  expect(anchor?.extraction?.invoice_number).toBe('SL-2023-0417')
})

it('erzeugt bei null Verträgen auch unter Ankerbedingungen keinen Vertragsbrief und keine Vertragsaktion', () => {
  const { days } = createWorld({ ...options, vertraege: 0 })
  expect(
    days.flatMap(({ letters }) =>
      letters.filter(({ extraction }) => extraction?.contract),
    ),
  ).toHaveLength(0)
  expect(
    days.flatMap(({ actions }) =>
      actions.filter(({ kind }) => kind === 'contract'),
    ),
  ).toHaveLength(0)
})

it('erzeugt bei einem Vertrag genau den Anker mit seiner Kündigungsfrist', () => {
  const { days } = createWorld({ ...options, vertraege: 1 })
  const contracts = days
    .flatMap(({ letters }) => letters)
    .filter(({ extraction }) => extraction?.contract)
  expect(contracts).toHaveLength(1)
  expect(contracts[0]).toMatchObject({
    key: 'Vertrag-Anker',
    extraction: {
      contract: {
        end_date: '2026-08-14',
        notice_period: '30 Tage zum Laufzeitende',
      },
    },
  })
})

it.each([
  { briefe: 300, absender: 40, jahre: 5, zahlungen: 150, vertraege: 20 },
  { briefe: 3000, absender: 300, jahre: 5, zahlungen: 1500, vertraege: 200 },
  { briefe: 10000, absender: 500, jahre: 10, zahlungen: 5000, vertraege: 400 },
])('verteilt Zahlungen und Aufgaben bei $briefe Briefen', (size) => {
  const world = createWorld({ ...options, ...size, seed: 223 })
  expect(world.senders).toHaveLength(size.absender)
  const letters = world.days.flatMap(({ letters }) => letters)
  expect(letters).toHaveLength(size.briefe)
  const payments = new Map(
    letters.flatMap(({ key, extraction }) =>
      extraction?.payment ? [[key, extraction.payment] as const] : [],
    ),
  )
  expect(payments.size).toBe(size.zahlungen)
  expect(letters.filter(({ extraction }) => extraction?.contract)).toHaveLength(
    size.vertraege,
  )
  const actions = world.days.flatMap(({ actions }) => actions)
  const settlements = actions.filter((action) => action.kind === 'settle')
  const transfers = settlements.filter(({ letters }) => letters.length > 1)
  const paid = settlements.flatMap(({ letters }) => letters)
  const bundled = transfers.flatMap(({ letters }) => letters)
  expect(new Set(paid).size).toBe(paid.length)
  expect(bundled.length / paid.length).toBeGreaterThanOrEqual(0.03)
  expect(bundled.length / paid.length).toBeLessThanOrEqual(0.05)
  for (const { letters } of transfers) {
    expect(letters.length).toBeLessThanOrEqual(4)
    expect(
      new Set(letters.map((key) => payments.get(key)!.recipient)).size,
    ).toBe(1)
  }
  const tasks = letters.filter(({ extraction }) => extraction?.tasks?.length)
  expect(tasks.length / size.briefe).toBeGreaterThanOrEqual(0.08)
  expect(tasks.length / size.briefe).toBeLessThanOrEqual(0.1)
  expect(actions.some(({ kind }) => kind === 'finish-task')).toBe(true)
  const deferred = actions.filter(({ kind }) => kind === 'defer-payment').length
  const lifted = actions.filter(({ kind }) => kind === 'undefer-payment').length
  expect(
    Math.abs(deferred - lifted - size.zahlungen * 0.01),
  ).toBeLessThanOrEqual(1)
  expect(lifted).toBeGreaterThan(0)
  if (size.briefe === 3000) {
    const rules = actions.filter(({ kind }) => kind === 'rule').length
    expect(rules).toBeGreaterThanOrEqual(10)
    expect(rules).toBeLessThanOrEqual(20)
    const folders = actions.find((action) => action.kind === 'folders')!.folders
    expect(folders.length).toBeGreaterThanOrEqual(5)
    expect(folders.length).toBeLessThanOrEqual(8)
    expect(transfers.length).toBeGreaterThanOrEqual(20)
    expect(transfers.length).toBeLessThanOrEqual(40)
    expect(transfers.some(({ adjustment }) => adjustment)).toBe(true)
    for (const word of [
      'Nebenkostenabrechnung',
      'Beitragsanpassung',
      'Bescheid',
      'Zahnarzt',
      'Mahnung',
    ]) {
      const pattern = new RegExp(`\\b${word}\\b`, 'iu')
      const matching = letters.filter(
        ({ pages, extraction }) =>
          extraction &&
          pages.some((page) => page.some((line) => pattern.test(line))),
      )
      expect(
        new Set(matching.map(({ extraction }) => extraction!.subject)).size,
        word,
      ).toBeGreaterThanOrEqual(4)
      expect(
        new Set(matching.map(({ day }) => day.slice(0, 4))).size,
        word,
      ).toBeGreaterThanOrEqual(3)
    }
  }
})

it('verwendet gültige Test-IBANs und reservierte Kontaktadressen', () => {
  const world = createWorld({
    ...options,
    briefe: 300,
    absender: 40,
    zahlungen: 150,
    vertraege: 20,
  })
  expect(world.senders).toHaveLength(40)
  for (const { iban, email, website } of world.senders) {
    expect(isValidIban(iban)).toBe(true)
    expect(iban.slice(4, 12)).toBe('00000000')
    expect(email).toMatch(/@example\.(?:org|com|net)$/u)
    expect(new URL(website).hostname).toMatch(
      /(?:^|\.)example\.(?:org|com|net)$/u,
    )
  }
  const text = world.days
    .flatMap((day) => day.letters.flatMap(({ pages }) => pages.flat()))
    .join('\n')
  const ibans = text.match(/\bDE\d{20}\b/gu) ?? []
  expect(ibans.length).toBeGreaterThan(100)
  for (const iban of new Set(ibans)) {
    expect(isValidIban(iban)).toBe(true)
    expect(iban.slice(4, 12)).toBe('00000000')
  }
  expect(text).not.toMatch(
    /\b(?:10\.\d+|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d+\.\d+\b/u,
  )
  expect(text).not.toMatch(/\bf[cd][0-9a-f]{2}:[0-9a-f:]+\b/iu)
})
