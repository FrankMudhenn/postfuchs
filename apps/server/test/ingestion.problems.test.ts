import { spawnSync } from 'node:child_process'
import {
  chmod,
  link,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Writable } from 'node:stream'
import Fastify, { type InjectOptions } from 'fastify'
import { ingestionStatusSchema, statusResponseSchema } from '@postfuchs/shared'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { buildApp } from '../src/app.js'
import { loadConfig } from '../src/config.js'
import { documents } from '../src/db/schema.js'
import type { PdfTools } from '../src/ingestion/tools.js'
import { displayFileName, ingestionStatus } from '../src/ingestion/status.js'
import { testSetupCode, tempEnvironment } from './fixtures.js'
import { ingestionFixture, waitLimit } from './ingestion-fixtures.js'
import { textPdf } from './pdf-fixtures.js'
import { fakeJpeg } from './photo-fixtures.js'

const waitFor = { interval: 10, timeout: waitLimit }
const validPdf = textPdf(['Erfundener Brief'])
// Fixed wall clock for the times shown with problems.
const seen = '2026-11-22T08:15:00.000Z'
const now = () => new Date(seen)

const tools: PdfTools = {
  pageCount: async () => 1,
  recognize: async (original, output) =>
    writeFile(output, await readFile(original)),
  extractText: async () => 'Erfundener Text',
  imagesToPdf: async () => {
    throw new Error('Hier werden keine Fotos erwartet.')
  },
  renderThumbnails: async (_pdf, prefix) =>
    writeFile(`${prefix}-1.jpg`, fakeJpeg(160, 240, 'Bild')),
}

function loggedFixture() {
  let logs = ''
  const fixture = ingestionFixture(
    Fastify({
      logger: {
        stream: new Writable({
          write(chunk: Buffer, _encoding, callback) {
            logs += chunk.toString()
            callback()
          },
        }),
      },
    }).log,
  )
  return { fixture, logs: () => logs }
}

// Taking rights away does not stop root, so these tests need another user.
const itWithRights = it.skipIf(process.getuid?.() === 0)

/** Restores permissions a test took away, so the temp folders can go. */
function restoreLater(path: string, mode = 0o700) {
  onTestFinished(() => chmod(path, mode).catch(() => undefined))
}

describe('displayFileName', () => {
  it('replaces control, format and invalid characters and keeps the rest as text', () => {
    expect(displayFileName(Buffer.from('Brief\u0007\nvom Amt.pdf'))).toBe(
      'Brief��vom Amt.pdf',
    )
    // A right-to-left override would show "Rechnungexe.pdf" reversed.
    expect(displayFileName(Buffer.from('Rechnung‮fdp.exe'))).toBe(
      'Rechnung�fdp.exe',
    )
    expect(displayFileName(Buffer.from('Zeile Absatz '))).toBe('Zeile�Absatz�')
    expect(displayFileName(Buffer.from([0x41, 0xff, 0xfe, 0x42]))).toBe('A��B')
    expect(
      displayFileName(Buffer.from('<img src=x onerror=alert(1)>.pdf')),
    ).toBe('<img src=x onerror=alert(1)>.pdf')
    expect(displayFileName(Buffer.from('Grüße – März 2026.pdf'))).toBe(
      'Grüße – März 2026.pdf',
    )
  })

  it('cuts names longer than 120 characters to 119 and an ellipsis', () => {
    expect(displayFileName(Buffer.from('a'.repeat(120)))).toBe('a'.repeat(120))
    expect(displayFileName(Buffer.from('a'.repeat(121)))).toBe(
      `${'a'.repeat(119)}…`,
    )
    // Characters, not bytes: "ü" takes two bytes in UTF-8.
    expect(displayFileName(Buffer.from('ü'.repeat(300)))).toBe(
      `${'ü'.repeat(119)}…`,
    )
  })
})

describe('ingestion problems', () => {
  itWithRights(
    'shows an unreadable scan with name and time, never logs its name, and drops it once the rights are fixed and it is archived',
    async () => {
      const { fixture, logs } = loggedFixture()
      const { scanDir } = fixture.config
      const scan = join(scanDir, 'Brief nicht lesbar.pdf')
      await writeFile(scan, validPdf)
      await chmod(scan, 0o000)
      restoreLater(scan, 0o600)
      const ingestion = fixture.start({
        tools,
        clock: fixture.clock,
        now,
        retryDelayMs: 500,
      })
      await fixture.fullPass()
      // Not stable yet, so not tried yet.
      expect(ingestionStatus(fixture.db, ingestion).problems).toEqual([])

      await fixture.elapse()
      await fixture.fullPass()
      expect(ingestionStatus(fixture.db, ingestion)).toEqual({
        working: true,
        lastIngestedAt: null,
        problems: [
          {
            kind: 'unreadable',
            folder: 'scan',
            fileName: 'Brief nicht lesbar.pdf',
            since: seen,
            count: null,
          },
        ],
        moreProblems: 0,
        legacyFolder: false,
        rescannedInTrash: 0,
      })
      // Still shown while the next attempt waits.
      await fixture.fullPass()
      expect(ingestionStatus(fixture.db, ingestion).problems).toHaveLength(1)
      expect(logs()).toContain('"code":"EACCES"')

      await chmod(scan, 0o600)
      await fixture.elapse()
      await vi.waitFor(
        () =>
          expect(fixture.rows()).toMatchObject([
            {
              originalFileName: 'Brief nicht lesbar.pdf',
              ocrStatus: 'complete',
            },
          ]),
        waitFor,
      )
      await fixture.fullPass()
      const status = ingestionStatus(fixture.db, ingestion)
      expect(status.problems).toEqual([])
      expect(status.lastIngestedAt).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u,
      )
      expect(logs()).not.toContain('lesbar')
    },
  )

  it('shows links, hard links, subfolders and special files once they stayed for the stability period, and drops them once removed', async () => {
    const fixture = ingestionFixture()
    const { scanDir, archiveDir } = fixture.config
    const outside = join(dirname(archiveDir), 'aussen.pdf')
    await writeFile(outside, validPdf)
    await symlink(outside, join(scanDir, 'verknuepfung.pdf'))
    await link(outside, join(scanDir, 'hart.pdf'))
    await mkdir(join(scanDir, 'unterordner'))
    expect(spawnSync('mkfifo', [join(scanDir, 'rohr')]).status).toBe(0)
    // Left alone without a notice.
    await mkdir(join(scanDir, 'lost+found'))
    await mkdir(join(scanDir, '@eaDir'))
    await mkdir(join(scanDir, '#recycle'))
    await writeFile(join(scanDir, 'leer.pdf'), '')
    await writeFile(join(scanDir, '.versteckt.pdf'), validPdf)
    await writeFile(join(scanDir, 'upload.part'), validPdf)
    const ingestion = fixture.start({ tools, clock: fixture.clock, now })
    await fixture.fullPass()
    expect(ingestionStatus(fixture.db, ingestion).problems).toEqual([])

    await fixture.elapse()
    await fixture.fullPass()
    const shown = ingestionStatus(fixture.db, ingestion)
    expect(shown.working).toBe(true)
    expect(
      [...shown.problems].sort((a, b) =>
        (a.fileName ?? '').localeCompare(b.fileName ?? ''),
      ),
    ).toEqual([
      {
        kind: 'hard-link',
        folder: 'scan',
        fileName: 'hart.pdf',
        since: seen,
        count: null,
      },
      {
        kind: 'special',
        folder: 'scan',
        fileName: 'rohr',
        since: seen,
        count: null,
      },
      {
        kind: 'folder',
        folder: 'scan',
        fileName: 'unterordner',
        since: seen,
        count: null,
      },
      {
        kind: 'link',
        folder: 'scan',
        fileName: 'verknuepfung.pdf',
        since: seen,
        count: null,
      },
    ])

    for (const name of ['verknuepfung.pdf', 'hart.pdf', 'unterordner', 'rohr'])
      await rm(join(scanDir, name), { recursive: true })
    await fixture.fullPass()
    expect(ingestionStatus(fixture.db, ingestion).problems).toEqual([])
    // Nothing changed about what is taken.
    expect(fixture.rows()).toEqual([])
  })

  it('shows a hard link only once it stopped changing for the stability period', async () => {
    const fixture = ingestionFixture()
    const { scanDir, archiveDir } = fixture.config
    const outside = join(dirname(archiveDir), 'waechst.pdf')
    await writeFile(outside, validPdf)
    await link(outside, join(scanDir, 'waechst.pdf'))
    const ingestion = fixture.start({ tools, clock: fixture.clock, now })
    await fixture.fullPass()
    await fixture.elapse()
    // Still being written: the stability period starts again.
    await writeFile(outside, Buffer.concat([validPdf, Buffer.from('mehr')]))
    await fixture.fullPass()
    expect(ingestionStatus(fixture.db, ingestion).problems).toEqual([])

    await fixture.elapse()
    await fixture.fullPass()
    expect(ingestionStatus(fixture.db, ingestion).problems).toEqual([
      {
        kind: 'hard-link',
        folder: 'scan',
        fileName: 'waechst.pdf',
        since: seen,
        count: null,
      },
    ])
  })

  it('lists 20 entry problems and counts the rest', async () => {
    const fixture = ingestionFixture()
    const { scanDir } = fixture.config
    for (let index = 0; index < 23; index++)
      await mkdir(join(scanDir, `ordner-${String(index).padStart(2, '0')}`))
    const ingestion = fixture.start({ tools, clock: fixture.clock, now })
    await fixture.elapse()
    await fixture.fullPass()
    const status = ingestionStatus(fixture.db, ingestion)
    expect(status.problems).toHaveLength(20)
    expect(status.moreProblems).toBe(3)
  })

  itWithRights(
    'shows a scan folder that cannot be read, and recovers',
    async () => {
      const fixture = ingestionFixture()
      const { scanDir } = fixture.config
      const ingestion = fixture.start({ tools, clock: fixture.clock, now })
      await fixture.fullPass()
      expect(ingestionStatus(fixture.db, ingestion).working).toBe(true)

      await chmod(scanDir, 0o300)
      restoreLater(scanDir)
      await fixture.fullPass()
      expect(ingestionStatus(fixture.db, ingestion)).toEqual({
        working: false,
        lastIngestedAt: null,
        problems: [
          {
            kind: 'scan-folder-unreadable',
            folder: 'scan',
            fileName: null,
            since: seen,
            count: null,
          },
        ],
        moreProblems: 0,
        legacyFolder: false,
        rescannedInTrash: 0,
      })

      await chmod(scanDir, 0o700)
      await fixture.fullPass()
      expect(ingestionStatus(fixture.db, ingestion).problems).toEqual([])
      expect(ingestionStatus(fixture.db, ingestion).working).toBe(true)
    },
  )

  it('shows a missing private folder and the new letters that wait for text recognition because of it', async () => {
    const fixture = ingestionFixture()
    const { scanDir, scanPrivateDir } = fixture.config
    const ingestion = fixture.start({ tools, clock: fixture.clock, now })
    await fixture.fullPass()

    const away = join(dirname(scanPrivateDir), 'privat-weg')
    await rename(scanPrivateDir, away)
    await writeFile(join(scanDir, 'brief.pdf'), validPdf)
    await fixture.elapse()
    await vi.waitFor(
      () => expect(fixture.rows()).toMatchObject([{ ocrStatus: 'pending' }]),
      waitFor,
    )
    await fixture.fullPass()
    const status = ingestionStatus(fixture.db, ingestion)
    expect(status.working).toBe(false)
    expect(status.problems).toEqual([
      {
        kind: 'scan-folder-unavailable',
        folder: 'privat',
        fileName: null,
        since: seen,
        count: null,
      },
      {
        kind: 'ocr-waiting',
        folder: null,
        fileName: null,
        since: null,
        count: 1,
      },
    ])

    await rename(away, scanPrivateDir)
    await vi.waitFor(
      () => expect(fixture.rows()).toMatchObject([{ ocrStatus: 'complete' }]),
      waitFor,
    )
    expect(ingestionStatus(fixture.db, ingestion)).toMatchObject({
      working: true,
      problems: [],
    })
  })

  it('shows an unusable handover folder and drops it once the foreign entry is gone', async () => {
    const fixture = ingestionFixture()
    const { scanDir } = fixture.config
    await writeFile(join(scanDir, '.postfuchs-uebergabe'), 'fremd')
    const ingestion = fixture.start({ tools, clock: fixture.clock, now })
    await fixture.fullPass()
    expect(ingestionStatus(fixture.db, ingestion)).toMatchObject({
      working: false,
      problems: [
        {
          kind: 'handover-unusable',
          folder: 'scan',
          fileName: null,
          since: seen,
          count: null,
        },
      ],
    })

    await rm(join(scanDir, '.postfuchs-uebergabe'))
    await fixture.fullPass()
    expect(ingestionStatus(fixture.db, ingestion)).toMatchObject({
      working: true,
      problems: [],
    })
  })

  itWithRights(
    'shows when the handover folder was taken away with scans waiting in it, without stopping the ingestion',
    async () => {
      const fixture = ingestionFixture()
      const { scanDir, archiveDir } = fixture.config
      const ingestion = fixture.start({
        tools,
        clock: fixture.clock,
        now,
        missingOriginalGraceMs: 1_000_000,
      })
      await fixture.fullPass()
      // The archive is stuck, so the scan waits in the handover folder.
      await chmod(archiveDir, 0o500)
      restoreLater(archiveDir)
      await writeFile(join(scanDir, 'wartet.pdf'), validPdf)
      await fixture.elapse()
      await fixture.fullPass()
      expect(await readdir(scanDir)).toEqual(['.postfuchs-uebergabe'])
      expect(await readdir(join(scanDir, '.postfuchs-uebergabe'))).toHaveLength(
        1,
      )
      await rename(
        join(scanDir, '.postfuchs-uebergabe'),
        join(scanDir, '.umbenannt'),
      )
      await fixture.fullPass()
      expect(ingestionStatus(fixture.db, ingestion)).toMatchObject({
        working: true,
        problems: [
          {
            kind: 'handover-lost',
            folder: 'scan',
            fileName: null,
            since: seen,
            count: null,
          },
        ],
      })
    },
  )

  it('shows nothing when an empty handover folder is removed', async () => {
    const fixture = ingestionFixture()
    const { scanDir } = fixture.config
    await writeFile(join(scanDir, 'vorher.pdf'), validPdf)
    const ingestion = fixture.start({ tools, clock: fixture.clock, now })
    await fixture.elapse()
    await vi.waitFor(
      () => expect(fixture.rows()).toMatchObject([{ ocrStatus: 'complete' }]),
      waitFor,
    )
    await fixture.elapse()
    await rm(join(scanDir, '.postfuchs-uebergabe'), { recursive: true })
    await fixture.fullPass()
    expect(ingestionStatus(fixture.db, ingestion)).toMatchObject({
      working: true,
      problems: [],
    })
  })

  itWithRights(
    'names entries that cannot even be examined instead of calling the whole folder unreadable',
    async () => {
      const fixture = ingestionFixture()
      const { scanDir } = fixture.config
      await writeFile(join(scanDir, 'brief.pdf'), validPdf)
      const ingestion = fixture.start({ tools, clock: fixture.clock, now })
      await fixture.fullPass()
      // Listing works, looking at an entry does not (no search permission).
      await chmod(scanDir, 0o600)
      restoreLater(scanDir)
      await fixture.elapse()
      await fixture.fullPass()
      expect(ingestionStatus(fixture.db, ingestion)).toEqual({
        // Text recognition waits while the entry cannot be examined.
        working: false,
        lastIngestedAt: null,
        problems: [
          {
            kind: 'unreadable',
            folder: 'scan',
            fileName: 'brief.pdf',
            since: seen,
            count: null,
          },
        ],
        moreProblems: 0,
        legacyFolder: false,
        rescannedInTrash: 0,
      })

      await chmod(scanDir, 0o700)
      await fixture.elapse()
      await vi.waitFor(
        () => expect(fixture.rows()).toMatchObject([{ ocrStatus: 'complete' }]),
        waitFor,
      )
      await fixture.fullPass()
      expect(ingestionStatus(fixture.db, ingestion).problems).toEqual([])
    },
  )

  itWithRights(
    'shows a handed-over scan that cannot be archived under its recorded name until archiving works again',
    async () => {
      const fixture = ingestionFixture()
      const { scanDir, archiveDir } = fixture.config
      const ingestion = fixture.start({
        tools,
        clock: fixture.clock,
        now,
        retryDelayMs: 500,
        // The registered letter waits for its original instead of failing.
        missingOriginalGraceMs: 1_000_000,
      })
      await fixture.fullPass()
      // The archive cannot take new year folders; the staging folder exists.
      await chmod(archiveDir, 0o500)
      restoreLater(archiveDir)
      await writeFile(join(scanDir, 'Archiv klemmt.pdf'), validPdf)
      await fixture.elapse()
      await fixture.elapse()
      await fixture.fullPass()
      expect(await readdir(scanDir)).toEqual(['.postfuchs-uebergabe'])
      expect(ingestionStatus(fixture.db, ingestion).problems).toEqual([
        {
          kind: 'archive-failed',
          folder: 'scan',
          fileName: 'Archiv klemmt.pdf',
          since: seen,
          count: null,
        },
      ])

      await chmod(archiveDir, 0o700)
      await fixture.elapse()
      await vi.waitFor(
        () => expect(fixture.rows()).toMatchObject([{ ocrStatus: 'complete' }]),
        waitFor,
      )
      await fixture.fullPass()
      expect(ingestionStatus(fixture.db, ingestion).problems).toEqual([])
    },
  )

  it('shows a stopped ingestion and the letters it holds back while the archive cannot be prepared, and recovers', async () => {
    const fixture = ingestionFixture()
    const { archiveDir } = fixture.config
    await writeFile(join(archiveDir, '.staging'), 'keine Ablage')
    // A letter from before the restart, still waiting for text recognition.
    fixture.db
      .insert(documents)
      .values({
        sha256: 'a'.repeat(64),
        source: 'scan',
        originalFileName: 'vorher.pdf',
        originalPath: '2026/11/vorher/original.pdf',
        receivedAt: '2026-11-21 18:00:00',
        ocrStatus: 'pending',
      })
      .run()
    const ingestion = fixture.start({ tools, clock: fixture.clock, now })
    await fixture.fullPass()
    expect(ingestionStatus(fixture.db, ingestion)).toEqual({
      working: false,
      lastIngestedAt: '2026-11-21T18:00:00Z',
      problems: [
        {
          kind: 'ingestion-stopped',
          folder: null,
          fileName: null,
          since: seen,
          count: null,
        },
        {
          kind: 'ocr-waiting',
          folder: null,
          fileName: null,
          since: null,
          count: 1,
        },
      ],
      moreProblems: 0,
      legacyFolder: false,
      rescannedInTrash: 0,
    })

    await rm(join(archiveDir, '.staging'))
    await fixture.fullPass()
    expect(ingestionStatus(fixture.db, ingestion)).toMatchObject({
      working: true,
      problems: [],
    })
  })

  itWithRights(
    'holds text recognition back while entries of the private folder cannot be examined, so a private copy still makes the letter private',
    async () => {
      const fixture = ingestionFixture()
      const { scanDir, scanPrivateDir } = fixture.config
      const ingestion = fixture.start({ tools, clock: fixture.clock, now })
      await fixture.fullPass()
      const letter = textPdf([
        'Erfundener Brief, der auch privat abgelegt wurde',
      ])
      await writeFile(join(scanPrivateDir, 'brief.pdf'), letter)
      // "privat" can be listed, but its entries cannot be looked at.
      await chmod(scanPrivateDir, 0o600)
      restoreLater(scanPrivateDir)
      await writeFile(join(scanDir, 'brief.pdf'), letter)
      await fixture.elapse()
      await vi.waitFor(
        () =>
          expect(fixture.rows()).toMatchObject([
            { source: 'scan', ocrStatus: 'pending' },
          ]),
        waitFor,
      )
      await fixture.fullPass()
      expect(fixture.rows()).toMatchObject([
        { source: 'scan', ocrStatus: 'pending', analysisStatus: 'pending' },
      ])
      expect(ingestionStatus(fixture.db, ingestion).problems).toEqual([
        {
          kind: 'ocr-waiting',
          folder: null,
          fileName: null,
          since: null,
          count: 1,
        },
        {
          kind: 'unreadable',
          folder: 'privat',
          fileName: 'brief.pdf',
          since: seen,
          count: null,
        },
      ])

      // Readable again, but the private copy still has to become stable: the
      // letter keeps waiting until that copy has been taken.
      await chmod(scanPrivateDir, 0o700)
      await fixture.fullPass()
      expect(fixture.rows()).toMatchObject([
        { source: 'scan', ocrStatus: 'pending', analysisStatus: 'pending' },
      ])
      await fixture.elapse()
      await vi.waitFor(
        () =>
          expect(fixture.rows()).toMatchObject([
            {
              source: 'privat',
              analysisStatus: 'skipped',
              ocrStatus: 'complete',
            },
          ]),
        waitFor,
      )
      expect(fixture.rows()).toHaveLength(1)
    },
  )

  itWithRights(
    'lets text recognition go on once an entry that could not be examined turns out to be visible but not readable',
    async () => {
      const fixture = ingestionFixture()
      const { scanDir, scanPrivateDir } = fixture.config
      const ingestion = fixture.start({
        tools,
        clock: fixture.clock,
        now,
        retryDelayMs: 500,
      })
      await fixture.fullPass()
      const blocked = join(scanPrivateDir, 'anders.pdf')
      await writeFile(blocked, textPdf(['Erfundener anderer Brief']))
      await chmod(blocked, 0o000)
      restoreLater(blocked, 0o600)
      await chmod(scanPrivateDir, 0o600)
      restoreLater(scanPrivateDir)
      await writeFile(join(scanDir, 'brief.pdf'), validPdf)
      await fixture.elapse()
      await fixture.fullPass()
      expect(fixture.rows()).toMatchObject([
        { source: 'scan', ocrStatus: 'pending' },
      ])

      // The folder can be searched again; the file itself stays unreadable.
      await chmod(scanPrivateDir, 0o700)
      await fixture.elapse()
      await vi.waitFor(
        () =>
          expect(fixture.rows()).toMatchObject([
            { source: 'scan', ocrStatus: 'complete' },
          ]),
        waitFor,
      )
      await fixture.fullPass()
      expect(ingestionStatus(fixture.db, ingestion)).toEqual({
        working: true,
        lastIngestedAt: expect.stringMatching(
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u,
        ),
        problems: [
          {
            kind: 'unreadable',
            folder: 'privat',
            fileName: 'anders.pdf',
            since: seen,
            count: null,
          },
        ],
        moreProblems: 0,
        legacyFolder: false,
        rescannedInTrash: 0,
      })
    },
  )

  itWithRights(
    'keeps holding text recognition back across a poll that cannot list the private folder',
    async () => {
      const fixture = ingestionFixture()
      const { scanDir, scanPrivateDir } = fixture.config
      const ingestion = fixture.start({ tools, clock: fixture.clock, now })
      await fixture.fullPass()
      const letter = textPdf([
        'Erfundener Brief, der auch privat abgelegt wurde',
      ])
      await writeFile(join(scanPrivateDir, 'brief.pdf'), letter)
      await chmod(scanPrivateDir, 0o600)
      restoreLater(scanPrivateDir)
      await writeFile(join(scanDir, 'brief.pdf'), letter)
      await fixture.elapse()
      await vi.waitFor(
        () =>
          expect(fixture.rows()).toMatchObject([
            { source: 'scan', ocrStatus: 'pending' },
          ]),
        waitFor,
      )
      // Fixing the rights happens while the folder is briefly away (e.g. a
      // remount), so one poll cannot list it at all.
      const away = join(dirname(scanPrivateDir), 'privat-weg')
      await rename(scanPrivateDir, away)
      await chmod(away, 0o700)
      await fixture.fullPass()
      await rename(away, scanPrivateDir)
      await fixture.fullPass()
      expect(fixture.rows()).toMatchObject([
        { source: 'scan', ocrStatus: 'pending', analysisStatus: 'pending' },
      ])
      expect(ingestionStatus(fixture.db, ingestion).working).toBe(false)

      await fixture.elapse()
      await vi.waitFor(
        () =>
          expect(fixture.rows()).toMatchObject([
            {
              source: 'privat',
              analysisStatus: 'skipped',
              ocrStatus: 'complete',
            },
          ]),
        waitFor,
      )
      expect(fixture.rows()).toHaveLength(1)
    },
  )

  itWithRights(
    'shows scans lost with a handover folder that was replaced by a new one in one step',
    async () => {
      const fixture = ingestionFixture()
      const { scanDir, archiveDir } = fixture.config
      const ingestion = fixture.start({
        tools,
        clock: fixture.clock,
        now,
        missingOriginalGraceMs: 1_000_000,
      })
      await fixture.fullPass()
      await chmod(archiveDir, 0o500)
      restoreLater(archiveDir)
      await writeFile(join(scanDir, 'wartet.pdf'), validPdf)
      await fixture.elapse()
      await fixture.fullPass()
      expect(await readdir(join(scanDir, '.postfuchs-uebergabe'))).toHaveLength(
        1,
      )
      const handover = join(scanDir, '.postfuchs-uebergabe')
      await rename(handover, join(scanDir, '.umbenannt'))
      await mkdir(handover, { mode: 0o700 })
      await fixture.fullPass()
      expect(ingestionStatus(fixture.db, ingestion)).toMatchObject({
        working: true,
        problems: [
          {
            kind: 'handover-lost',
            folder: 'scan',
            fileName: null,
            since: seen,
            count: null,
          },
        ],
      })
    },
  )

  itWithRights(
    'shows a handover folder that cannot be created once, not once more for every waiting scan',
    async () => {
      const fixture = ingestionFixture()
      const { scanDir } = fixture.config
      await writeFile(join(scanDir, 'eins.pdf'), validPdf)
      await writeFile(join(scanDir, 'zwei.pdf'), textPdf(['Zweiter Brief']))
      await chmod(scanDir, 0o500)
      restoreLater(scanDir)
      const ingestion = fixture.start({ tools, clock: fixture.clock, now })
      await fixture.elapse()
      await fixture.fullPass()
      expect(ingestionStatus(fixture.db, ingestion)).toEqual({
        working: false,
        lastIngestedAt: null,
        problems: [
          {
            kind: 'handover-unusable',
            folder: 'scan',
            fileName: null,
            since: seen,
            count: null,
          },
        ],
        moreProblems: 0,
        legacyFolder: false,
        rescannedInTrash: 0,
      })
    },
  )

  itWithRights(
    'drops an entry problem whose cause is gone when the handover folder cannot be created instead',
    async () => {
      const fixture = ingestionFixture()
      const { scanDir } = fixture.config
      const scan = join(scanDir, 'erst-gesperrt.pdf')
      await writeFile(scan, validPdf)
      await chmod(scan, 0o000)
      restoreLater(scan, 0o600)
      const ingestion = fixture.start({
        tools,
        clock: fixture.clock,
        now,
        retryDelayMs: 500,
      })
      await fixture.elapse()
      await fixture.fullPass()
      expect(ingestionStatus(fixture.db, ingestion).problems).toMatchObject([
        { kind: 'unreadable', fileName: 'erst-gesperrt.pdf' },
      ])

      // The file becomes readable, but now the handover folder cannot be made.
      await rm(join(scanDir, '.postfuchs-uebergabe'), { recursive: true })
      await chmod(scan, 0o600)
      await chmod(scanDir, 0o500)
      restoreLater(scanDir)
      await fixture.elapse()
      await fixture.fullPass()
      expect(ingestionStatus(fixture.db, ingestion).problems).toEqual([
        {
          kind: 'handover-unusable',
          folder: 'scan',
          fileName: null,
          since: seen,
          count: null,
        },
      ])
    },
  )

  it('counts letters whose text recognition failed for good and reports the latest arrival', () => {
    const fixture = ingestionFixture()
    const letter = (id: number, receivedAt: string, ocrStatus: string) =>
      fixture.db
        .insert(documents)
        .values({
          sha256: String(id).repeat(64).slice(0, 64),
          source: 'scan',
          originalFileName: `brief-${id}.pdf`,
          originalPath: `2026/11/${id}/original.pdf`,
          receivedAt,
          ocrStatus: ocrStatus as 'pending',
        })
        .run()
    letter(1, '2026-11-20 09:30:00', 'error')
    letter(2, '2026-11-21 17:05:12', 'complete')
    letter(3, '2026-11-19 06:00:00', 'error')
    expect(ingestionStatus(fixture.db, undefined)).toEqual({
      working: false,
      lastIngestedAt: '2026-11-21T17:05:12Z',
      problems: [
        {
          kind: 'ocr-failed',
          folder: null,
          fileName: null,
          since: null,
          count: 2,
        },
      ],
      moreProblems: 0,
      legacyFolder: false,
      rescannedInTrash: 0,
    })
  })
})

describe('status routes and uploads', () => {
  async function startApp(prepare?: (scanDir: string) => Promise<void>) {
    const config = loadConfig(tempEnvironment())
    await prepare?.(config.scanDir)
    let clock = 0
    const app = buildApp(config, {
      tools,
      stableMs: 20,
      pollIntervalMs: 5,
      retryDelayMs: 500,
      clock: () => clock,
      now,
    })
    onTestFinished(() => app.close())
    await app.listen({ port: 0, host: '127.0.0.1' })
    const cookies: Record<string, string> = {}
    let token = ''
    // The account the page belongs to, named on API requests like the web client (#209).
    let accountId: number | undefined
    async function send(
      method: NonNullable<InjectOptions['method']>,
      url: string,
      options: Pick<InjectOptions, 'payload' | 'headers'> = {},
    ) {
      const response = await app.inject({
        method,
        url,
        payload: options.payload,
        cookies,
        headers: {
          ...(accountId !== undefined &&
          !['/api/auth/session', '/api/auth/login', '/api/auth/setup'].includes(
            url,
          )
            ? { 'x-postfuchs-account': String(accountId) }
            : {}),
          'x-csrf-token': token,
          ...options.headers,
        },
      })
      for (const cookie of response.cookies) cookies[cookie.name] = cookie.value
      return response
    }
    const refresh = async () => {
      const data = (await send('GET', '/api/auth/session')).json<{
        csrfToken: string
        account: { id: number } | null
      }>()
      token = data.csrfToken
      accountId = data.account?.id
    }
    await refresh()
    expect(
      (
        await send('POST', '/api/auth/setup', {
          payload: {
            username: 'erika',
            password: 'erfundenes-passwort',
            setupCode: testSetupCode,
          },
        })
      ).statusCode,
    ).toBe(200)
    await refresh()
    const upload = () =>
      send('POST', '/api/uploads', {
        payload: validPdf,
        headers: {
          'content-type': 'application/pdf',
          'x-file-name': 'hochgeladen.pdf',
        },
      })
    return {
      app,
      config,
      send,
      upload,
      elapse: (ms: number) => {
        clock += ms
      },
    }
  }

  itWithRights(
    'refuses uploads into a scan folder whose handover folder cannot be created, and accepts them once it can',
    async () => {
      const context = await startApp((scanDir) => chmod(scanDir, 0o500))
      restoreLater(context.config.scanDir)
      const status = await context.send('GET', '/api/ingestion')
      expect(status.statusCode).toBe(200)
      expect(ingestionStatusSchema.parse(status.json<unknown>())).toEqual({
        working: false,
        lastIngestedAt: null,
        problems: [
          {
            kind: 'handover-unusable',
            folder: 'scan',
            fileName: null,
            since: seen,
            count: null,
          },
        ],
        moreProblems: 0,
        legacyFolder: false,
        rescannedInTrash: 0,
      })
      const publicStatus = await context.app.inject({
        method: 'GET',
        url: '/api/status',
      })
      expect(
        statusResponseSchema.parse(publicStatus.json<unknown>())
          .ingestionWorking,
      ).toBe(false)

      const refused = await context.upload()
      expect(refused.statusCode).toBe(503)
      expect(refused.json<unknown>()).toEqual({
        code: 'intake-blocked',
        params: { handoverDirectory: '.postfuchs-uebergabe' },
        message:
          'PostFuchs kann aus diesem Eingangsordner gerade keine Briefe übernehmen, weil er dort nicht schreiben darf oder sein Übergabeordner „.postfuchs-uebergabe“ unbrauchbar ist. Bitte prüfe die Rechte des Ordners.',
      })
      // A private upload goes to the other folder, which is fine.
      const privateUpload = await context.send(
        'POST',
        '/api/uploads?privat=1',
        {
          payload: validPdf,
          headers: { 'content-type': 'application/pdf' },
        },
      )
      expect(privateUpload.statusCode).toBe(202)

      // Fixed: the next attempt after the pause creates the folder.
      await chmod(context.config.scanDir, 0o700)
      context.elapse(1_000)
      await vi.waitFor(async () => {
        const recovered = ingestionStatusSchema.parse(
          (await context.send('GET', '/api/ingestion')).json<unknown>(),
        )
        expect(recovered.working).toBe(true)
        expect(recovered.problems).toEqual([])
      }, waitFor)
      expect((await context.upload()).statusCode).toBe(202)
    },
  )

  it('refuses uploads into a scan folder whose handover folder is unusable, and accepts them once the foreign entry is gone', async () => {
    const context = await startApp((scanDir) =>
      writeFile(join(scanDir, '.postfuchs-uebergabe'), 'fremd'),
    )
    const refused = await context.upload()
    expect(refused.statusCode).toBe(503)
    expect(refused.json<unknown>()).toEqual({
      code: 'intake-blocked',
      params: { handoverDirectory: '.postfuchs-uebergabe' },
      message:
        'PostFuchs kann aus diesem Eingangsordner gerade keine Briefe übernehmen, weil er dort nicht schreiben darf oder sein Übergabeordner „.postfuchs-uebergabe“ unbrauchbar ist. Bitte prüfe die Rechte des Ordners.',
    })
    expect(await readdir(context.config.scanDir)).toEqual([
      '.postfuchs-uebergabe',
    ])
    await rm(join(context.config.scanDir, '.postfuchs-uebergabe'))
    expect((await context.upload()).statusCode).toBe(202)
  })

  itWithRights(
    'refuses uploads into a scan folder whose handover folder PostFuchs cannot move scans into',
    async () => {
      const context = await startApp((scanDir) =>
        mkdir(join(scanDir, '.postfuchs-uebergabe'), { mode: 0o500 }),
      )
      restoreLater(join(context.config.scanDir, '.postfuchs-uebergabe'))
      const refused = await context.upload()
      expect(refused.statusCode).toBe(503)
      expect(await readdir(context.config.scanDir)).toEqual([
        '.postfuchs-uebergabe',
      ])
      await chmod(join(context.config.scanDir, '.postfuchs-uebergabe'), 0o700)
      expect((await context.upload()).statusCode).toBe(202)
    },
  )

  it('shows the ingestion status only to signed-in users', async () => {
    const context = await startApp()
    const response = await context.app.inject({
      method: 'GET',
      url: '/api/ingestion',
    })
    expect(response.statusCode).toBe(401)
    const publicStatus = await context.app.inject({
      method: 'GET',
      url: '/api/status',
    })
    expect(
      statusResponseSchema.parse(publicStatus.json<unknown>()).ingestionWorking,
    ).toBe(true)
  })
})
