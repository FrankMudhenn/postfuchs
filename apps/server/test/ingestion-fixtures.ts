import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import Fastify from 'fastify'
import type { FastifyBaseLogger } from 'fastify'
import { expect, onTestFinished, vi } from 'vitest'
import { loadConfig } from '../src/config.js'
import { openDatabase } from '../src/database.js'
import { documents } from '../src/db/schema.js'
import {
  startIngestion,
  type IngestionOptions,
} from '../src/ingestion/index.js'
import { tempEnvironment } from './fixtures.js'

/**
 * Upper bound for waiting until the ingestion loops got somewhere. It only
 * caps how long a test waits; every wait ends as soon as its condition holds.
 * Generous, so a slow or busy machine does not fail a test (#34, #51).
 */
export const waitLimit = 10_000

export function sha256(content: Buffer) {
  return createHash('sha256').update(content).digest('hex')
}

export function ingestionFixture(
  logger: FastifyBaseLogger = Fastify().log,
  environment = tempEnvironment(),
) {
  const config = loadConfig(environment)
  const { db, sqlite } = openDatabase(config.dataDir)
  let ingestion: ReturnType<typeof startIngestion> | undefined
  let now = 0
  // A jump of the test clock applies from the first scan round that starts
  // after the latest completed one when it is asked for (if a round is
  // running, the next one): every round then sees one test time for all of
  // its scan folders, like copies written at the same moment. A jump in the
  // middle of a round let a later folder see a file as stable while an
  // earlier one had seen its copy as new (#83).
  let pending: { after: number; to: number } | undefined
  /** Asks for the test clock to jump; it applies from the next scan round. */
  function requestJump() {
    pending = {
      after: ingestion!.passes()[0] ?? 0,
      to: (pending?.to ?? now) + 1_000,
    }
    return pending.after
  }
  function clock() {
    if (pending && ingestion && (ingestion.passes()[0] ?? 0) > pending.after) {
      now = pending.to
      pending = undefined
    }
    return now
  }
  async function fullPass() {
    if (!ingestion) throw new Error('ingestion not started')
    // Scanning and text recognition run as separate loops, in this order;
    // text recognition only takes what a finished scan round has seen. So
    // each loop in turn must finish two more passes.
    const { passes } = ingestion
    for (let loop = 0; loop < passes().length; loop++) {
      const target = (passes()[loop] ?? 0) + 2
      await vi.waitFor(
        () => expect(passes()[loop]).toBeGreaterThanOrEqual(target),
        { interval: 5, timeout: waitLimit },
      )
    }
  }
  onTestFinished(async () => {
    await ingestion?.stop()
    sqlite.close()
  })
  return {
    config,
    db,
    rows: () => db.select().from(documents).orderBy(documents.id).all(),
    search: (query: string) =>
      sqlite
        .prepare<[string], { rowid: number }>(
          'SELECT rowid FROM document_fts WHERE document_fts MATCH ?',
        )
        .all(query)
        .map(({ rowid }) => rowid),
    /**
     * Waits until two more passes have completed, so at least one whole pass
     * started after this call: anything changed before it has been seen.
     */
    fullPass,
    /** Test time for `start({ clock: fixture.clock })`; moves only via `elapse`. */
    clock,
    /**
     * Asks for the jump of `elapse` without waiting, e.g. from inside a scan
     * round; it still applies only from the next round on.
     */
    requestJump,
    /**
     * Lets every file present now become stable at the same moment: after a
     * full pass has seen them, the test clock jumps past the stability period
     * from the next scan round on, never within a round. Returns once the
     * jump applies to everything seen afterwards.
     */
    elapse: async () => {
      await fullPass()
      const { passes } = ingestion!
      const after = requestJump()
      // Returns once that round is over: whatever the test changes from here
      // on is seen at the new time.
      await vi.waitFor(() => expect(passes()[0]).toBeGreaterThan(after), {
        interval: 5,
        timeout: waitLimit,
      })
    },
    start: (options?: IngestionOptions) => {
      // A new ingestion counts its rounds from zero: a waiting jump applies.
      if (pending) {
        now = pending.to
        pending = undefined
      }
      ingestion = startIngestion(config, db, logger, {
        stableMs: 20,
        pollIntervalMs: 5,
        missingOriginalGraceMs: 300,
        ...options,
      })
      return ingestion
    },
  }
}

// Fixed name from the design of #20; deliberately not imported from the code.
const handover = '.postfuchs-uebergabe'

/**
 * Lists a scan folder without its handover folder. The handover folder must
 * exist and, as every handed-over scan has been archived, be empty. Text
 * recognition runs in its own loop and may finish a letter before the scan
 * loop has removed the letter's emptied handover entry, so this waits for it.
 */
export async function scanFolderFiles(directory: string) {
  await vi.waitFor(
    async () => expect(await readdir(join(directory, handover))).toEqual([]),
    { interval: 5, timeout: waitLimit },
  )
  return scanFolderEntries(directory)
}

/** Contents of the scans that wait in a scan folder's handover folder. */
export async function handedOverScans(directory: string) {
  const contents: Buffer[] = []
  for (const item of await readdir(join(directory, handover))) {
    expect((await readdir(join(directory, handover, item))).sort()).toEqual([
      'datei',
      'info.json',
    ])
    contents.push(await readFile(join(directory, handover, item, 'datei')))
  }
  return contents
}

/** Lists a scan folder without its handover folder, which must exist. */
export async function scanFolderEntries(directory: string) {
  const entries = await readdir(directory)
  expect(entries).toContain(handover)
  return entries.filter((entry) => entry !== handover).sort()
}
