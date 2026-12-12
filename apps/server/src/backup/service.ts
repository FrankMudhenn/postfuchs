import { randomBytes } from 'node:crypto'
import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import {
  backupDefaults,
  type BackupCertificateWay,
  type BackupCheckResult,
  type BackupErrorKind,
  type BackupRun,
  type BackupSettingsPatch,
  type BackupSettingsUpdate,
  type BackupStatus,
  type BackupTrigger,
} from '@postfuchs/shared'
import type Database from 'better-sqlite3'
import { and, desc, eq, gte, isNotNull, lte, ne, sql } from 'drizzle-orm'
import type { FastifyBaseLogger } from 'fastify'
import { loadDataSecret } from '../auth/secret.js'
import { addDays, atLocalHour, dayOf } from '../calendar.js'
import type { Config } from '../config.js'
import type { openDatabase } from '../database.js'
import {
  backupDamagedCopies,
  backupReadBack,
  backupRuns,
  backupSettings,
} from '../db/schema.js'
import { createSecretBox } from '../settings/secret-box.js'
import { layout } from './layout.js'
import { removeRestoreDownloads } from './restore-downloads.js'
import {
  databaseCopyPrefix,
  nextReadBackPrefix,
  runBackup,
  type PruneHold,
} from './run.js'
import { BackupError, type BackupTarget } from './target.js'
import { createFolderWay } from './ways/folder.js'
import { createRemoteWay } from './ways/remote.js'
import { createSftpWay } from './ways/sftp.js'
import { createSmbWay } from './ways/smb.js'
import {
  BackupSettingsError,
  type BackupWay,
  type SettingsRow,
} from './ways/way.js'

export { BackupSettingsError } from './ways/way.js'

type Db = ReturnType<typeof openDatabase>['db']

/** Errors that waiting a few minutes does not fix. */
const lastingErrors = new Set<BackupErrorKind>([
  'login-failed',
  'negotiation-failed',
  'share-missing',
  'encryption-unavailable',
  'certificate-unconfirmed',
  'certificate-changed',
  'redirected',
  'unencrypted-not-allowed',
  'target-not-writable',
  'not-home-network',
])
/** Runs kept in `backup_run`; older ones are removed. */
const keptRuns = 500
const dayMs = 24 * 60 * 60_000

/** Why a run's clean-up removed nothing; rows from before #264 mean 'clock'. */
function pruneHoldOf(
  run: Pick<typeof backupRuns.$inferSelect, 'pruneHeld' | 'pruneHeldReason'>,
): PruneHold | null {
  if (!run.pruneHeld) return null
  return run.pruneHeldReason === 'listing' || run.pruneHeldReason === 'own'
    ? run.pruneHeldReason
    : 'clock'
}
let warnedReadBackStatusFailed = false

export type BackupServiceOptions = {
  sqlite: Database.Database
  db: Db
  config: Pick<Config, 'archiveDir' | 'dataDir' | 'backupDir'>
  logger: FastifyBaseLogger
  /** The adjustable clock of the app (schedule, "too old"). */
  now?: () => Date
  onPermissionsFixed?: (fileName: string) => void
  /** After a failed attempt, the next one waits this long (NAS asleep). */
  retryAfterMs?: number
  /** How often the schedule is checked; 0 turns the timer off (tests). */
  tickMs?: number
  /**
   * Whether the backup folder must lie on another drive than archive and
   * data (so an unmounted share is noticed). Only tests turn it off.
   */
  folderOnOtherDrive?: boolean
  /** How long fetching the NAS key waits. */
  hostKeyTimeoutMs?: number
  /** Longest wait for one SFTP answer (tests shorten it). */
  sftpOperationMs?: number
  smbclientPath?: string
  smbPort?: number
  smbOperationMs?: number
  webdavOperationMs?: number
  ftpOperationMs?: number
  certificateTimeoutMs?: number
  /** Only tests supply their own certificate authorities. */
  certificateAuthorities?: string[]
}

/**
 * The backup to the NAS (#69): settings, the daily schedule with retries
 * while the NAS sleeps, "jetzt sichern", and the notices. Runs one after the
 * other, never two at once.
 */
export function createBackupService(options: BackupServiceOptions) {
  const { db, logger } = options
  const now = options.now ?? (() => new Date())
  const retryAfterMs = options.retryAfterMs ?? 15 * 60_000
  const tickMs = options.tickMs ?? 60_000
  const box = createSecretBox(
    loadDataSecret(
      options.config.dataDir,
      'backup-key-secret',
      'Der Schlüssel für die Zugangsdaten der Sicherung ist ungültig.',
      options.onPermissionsFixed,
    ),
  )

  let running:
    | {
        startedAt: Date
        trigger: BackupTrigger
        way: BackupWay | undefined
        done: number
        total: number
        controller: AbortController
        work: Promise<void>
      }
    | undefined
  let timer: ReturnType<typeof setInterval> | undefined
  let stopped = false
  const accessRevoked = Symbol()

  const folder = createFolderWay(options)
  const wayContext = {
    now,
    row,
    save,
    isStopped: () => stopped,
    box,
  }
  const sftp = createSftpWay(options, wayContext)
  const smb = createSmbWay(options, { box })
  const remote = {
    webdav: createRemoteWay('webdav', options, wayContext),
    ftp: createRemoteWay('ftp', options, wayContext),
  }
  const ways: readonly BackupWay[] = [
    folder,
    sftp,
    smb,
    remote.webdav,
    remote.ftp,
  ]
  const wayDefaults: Partial<SettingsRow> = Object.assign(
    {},
    ...ways.map((way) => way.defaults),
  )

  function wayFor(settings: SettingsRow) {
    return ways.find((way) => way.kind === settings.target)
  }

  function row(): SettingsRow {
    const existing = db
      .select()
      .from(backupSettings)
      .where(eq(backupSettings.id, 1))
      .get()
    if (existing) return existing
    return {
      id: 1,
      enabled: false,
      restorePending: false,
      enabledAt: null,
      target: null,
      ...wayDefaults,
      scheduleHour: backupDefaults.scheduleHour,
      keepDays: backupDefaults.keepDays,
      keepWeeks: backupDefaults.keepWeeks,
      keepMonths: backupDefaults.keepMonths,
      keepYears: backupDefaults.keepYears,
      warnAfterDays: backupDefaults.warnAfterDays,
      accessChangedAt: null,
      updatedAt: now().toISOString(),
      updatedByAccountId: null,
    } as SettingsRow
  }

  function save(values: Partial<SettingsRow>) {
    const current = row()
    // The switch, password and trust confirmation can be saved in any order.
    // Clear the reminder in the same write that completes setup.
    const next = { ...current, ...values }
    if (current.restorePending && next.enabled && targetProblem(next) === null)
      values = { ...values, restorePending: false }
    db.insert(backupSettings)
      .values({ ...current, ...values, id: 1 })
      .onConflictDoUpdate({ target: backupSettings.id, set: values })
      .run()
  }

  /** "Verbindung prüfen" in progress, stopped like a run when access ends. */
  const checks = new Set<{
    way: BackupWay | undefined
    controller: AbortController
    work: Promise<unknown>
  }>()

  async function stopRevokedRun(current: SettingsRow, next: SettingsRow) {
    const stopping = [running, ...checks].filter(
      (active) => active?.way?.revokesAccess?.(current, next) === true,
    )
    for (const active of stopping) active!.controller.abort(accessRevoked)
    await Promise.all(stopping.map((active) => active!.work))
  }

  async function checkConnection(
    settings: SettingsRow,
    signal: AbortSignal,
  ): Promise<BackupCheckResult> {
    try {
      const session = await target(settings).open(signal)
      try {
        await session.makeFolder(layout.root)
        const name = `${layout.root}/.pruefung-${randomBytes(6).toString('hex')}`
        await session.writeFile(
          name,
          `.tmp-pruefung-${randomBytes(6).toString('hex')}`,
          Readable.from([Buffer.from('PostFuchs\n')]),
        )
        await session.removeFile(name)
      } finally {
        await session.close().catch(() => undefined)
      }
      return { ok: true, errorKind: null }
    } catch (error) {
      const kind = signal.aborted
        ? 'interrupted'
        : error instanceof BackupError
          ? error.kind
          : 'failed'
      logger.warn({ code: 'BACKUP_CHECK_FAILED', kind })
      return { ok: false, errorKind: kind }
    }
  }

  function target(settings: SettingsRow): BackupTarget {
    const way = wayFor(settings)
    if (!way) throw new BackupError('not-configured')
    return way.target(settings)
  }

  function runs(limit: number) {
    return db
      .select()
      .from(backupRuns)
      .orderBy(desc(backupRuns.id))
      .limit(limit)
      .all()
  }

  /**
   * The latest success at the current target: one at a target used before
   * (another NAS, another folder) does not count for the schedule, the
   * notices and the page.
   */
  function lastSuccess(settings: SettingsRow = row()) {
    return db
      .select()
      .from(backupRuns)
      .where(
        and(
          eq(backupRuns.status, 'success'),
          gte(backupRuns.startedAt, settings.accessChangedAt ?? ''),
        ),
      )
      .orderBy(desc(backupRuns.id))
      .limit(1)
      .get()
  }

  /** The latest success at any target (kept when old runs are cleared). */
  function lastSuccessAnywhere() {
    return db
      .select({ id: backupRuns.id })
      .from(backupRuns)
      .where(eq(backupRuns.status, 'success'))
      .orderBy(desc(backupRuns.id))
      .limit(1)
      .get()
  }

  function toRun(run: typeof backupRuns.$inferSelect): BackupRun {
    return {
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      trigger: run.trigger,
      status: run.status,
      errorKind: run.errorKind,
      stand: run.stand,
      files: run.files,
      uploadedFiles: run.uploadedFiles,
      uploadedBytes: run.uploadedBytes,
      skippedFiles: run.skippedFiles,
      damagedCopies: run.damagedCopies,
      repairedCopies: run.repairedCopies,
    }
  }

  /**
   * The newest scheduled time at or before `at`, the hour counted in the
   * time zone of PostFuchs (calendar.ts), not that of the process.
   */
  function slotBefore(at: Date, hour: number) {
    const day = dayOf(at)
    const slot = atLocalHour(day, hour)
    return slot.getTime() > at.getTime()
      ? atLocalHour(addDays(day, -1), hour)
      : slot
  }

  /** The scheduled time one day after `slot`. */
  function slotAfter(slot: Date, hour: number) {
    return atLocalHour(addDays(dayOf(slot), 1), hour)
  }

  /** Build the target without opening a connection. */
  function targetProblem(settings: SettingsRow): BackupErrorKind | null {
    try {
      target(settings)
      return null
    } catch (error) {
      return error instanceof BackupError ? error.kind : 'failed'
    }
  }

  function configured(settings: SettingsRow) {
    const problem = targetProblem(settings)
    // Record a failed attempt for a fully configured target awaiting consent.
    return problem === null || problem === 'unencrypted-not-allowed'
  }

  /** When the next attempt is due; undefined if none is planned. */
  function nextAttempt(settings: SettingsRow) {
    if (!settings.enabled || !configured(settings)) return undefined
    const at = now()
    const slot = slotBefore(at, settings.scheduleHour)
    const success = lastSuccess(settings)
    // A run that finished after the scheduled time counts for it, even if it
    // began before (a retry), so no second full run follows right away.
    const successAt = success?.finishedAt ?? success?.startedAt
    if (successAt && new Date(successAt).getTime() >= slot.getTime())
      return slotAfter(slot, settings.scheduleHour)
    const last = runs(1)[0]
    if (last && last.status === 'failed') {
      const failedAt = new Date(last.startedAt)
      // The way to the NAS was corrected since: try at once.
      if (
        settings.accessChangedAt !== null &&
        new Date(settings.accessChangedAt).getTime() > failedAt.getTime()
      )
        return at
      if (last.errorKind !== null && lastingErrors.has(last.errorKind)) {
        // Trying a wrong password every 15 minutes could lock the account
        // on the NAS: wait for the next day or a change of the settings.
        const next = slotAfter(
          slotBefore(failedAt, settings.scheduleHour),
          settings.scheduleHour,
        )
        if (next.getTime() > at.getTime()) return next
      } else {
        const retry = new Date(failedAt.getTime() + retryAfterMs)
        if (retry.getTime() > at.getTime()) return retry
      }
    }
    return at
  }

  function notice(settings: SettingsRow): BackupStatus['notice'] {
    const success = lastSuccess(settings)
    const lastSuccessAt = success?.finishedAt ?? null
    const way = wayFor(settings)
    const kind = way?.notice?.(
      settings,
      () =>
        db
          .select({ errorKind: backupRuns.errorKind })
          .from(backupRuns)
          .where(
            and(
              eq(backupRuns.target, way.kind),
              ne(backupRuns.status, 'running'),
              gte(backupRuns.startedAt, settings.accessChangedAt ?? ''),
            ),
          )
          .orderBy(desc(backupRuns.id))
          .limit(1)
          .get()?.errorKind ?? null,
    )
    if (kind) return { kind, lastSuccessAt }
    if (settings.restorePending || !settings.enabled) return null
    const limit = settings.warnAfterDays * dayMs
    const at = now().getTime()
    if (success?.finishedAt) {
      if (at - new Date(success.finishedAt).getTime() > limit)
        return { kind: 'too-old', lastSuccessAt }
    } else {
      // Counted from switching on, or from the latest change of the target.
      const since = [settings.enabledAt, settings.accessChangedAt]
        .filter((time) => time !== null)
        .map((time) => new Date(time))
        .sort((first, second) => second.getTime() - first.getTime())[0]
      if (since && at - since.getTime() > limit)
        return { kind: 'never', lastSuccessAt: null }
    }
    const hold = success ? pruneHoldOf(success) : null
    if (hold === 'clock') return { kind: 'prune-held', lastSuccessAt }
    if (hold === 'listing') return { kind: 'prune-held-listing', lastSuccessAt }
    if (hold === 'own') return { kind: 'prune-held-own', lastSuccessAt }
    return null
  }

  function damageStatus(settings: SettingsRow): BackupStatus['damagedCopies'] {
    const target = wayFor(settings)?.targetId(settings) ?? null
    if (target === null) return null
    try {
      const findings = db
        .select({
          remaining: sql<number>`count(*)`,
          foundAt: sql<string | null>`max(${backupDamagedCopies.foundAt})`,
        })
        .from(backupDamagedCopies)
        .where(eq(backupDamagedCopies.target, target))
        .get()
      // The last successful run on this target (#157).
      const success = db
        .select({
          repaired: backupReadBack.repairedCopies,
          finishedAt: backupReadBack.updatedAt,
        })
        .from(backupReadBack)
        .where(eq(backupReadBack.target, target))
        .get()
      const repaired = success?.repaired ?? 0
      if (findings?.foundAt)
        return {
          foundAt: findings.foundAt,
          remaining: findings.remaining,
          repaired,
        }
      if (repaired > 0 && success?.finishedAt)
        return { foundAt: success.finishedAt, remaining: 0, repaired }
    } catch {
      if (!warnedReadBackStatusFailed) {
        warnedReadBackStatusFailed = true
        logger.warn({ code: 'BACKUP_READ_BACK_STATUS_FAILED' })
      }
    }
    return null
  }

  function status(): BackupStatus {
    const settings = row()
    const success = lastSuccess()
    const last = runs(1)[0]
    const next = nextAttempt(settings)
    const wayStatus: Partial<BackupStatus> = Object.assign(
      {},
      ...ways.map((way) => way.status(settings)),
    )
    return {
      enabled: settings.enabled,
      target: settings.target,
      ...wayStatus,
      scheduleHour: settings.scheduleHour,
      keepDays: settings.keepDays,
      keepWeeks: settings.keepWeeks,
      keepMonths: settings.keepMonths,
      keepYears: settings.keepYears,
      warnAfterDays: settings.warnAfterDays,
      running: running
        ? {
            startedAt: running.startedAt.toISOString(),
            trigger: running.trigger,
            done: running.done,
            total: running.total,
          }
        : null,
      lastSuccess: success ? toRun(success) : null,
      lastRun: last ? toRun(last) : null,
      nextAttemptAt: running ? null : (next?.toISOString() ?? null),
      notice: notice(settings),
      ...(settings.restorePending && { restorePending: true }),
      damagedCopies: damageStatus(settings),
    } as BackupStatus
  }

  async function execute(trigger: BackupTrigger) {
    const settings = row()
    const startedAt = now()
    const controller = new AbortController()
    const way = wayFor(settings)
    const destination = way?.targetId(settings) ?? null
    const id = db
      .insert(backupRuns)
      .values({
        target: settings.target ?? folder.kind,
        trigger,
        status: 'running',
        startedAt: startedAt.toISOString(),
      })
      .returning({ id: backupRuns.id })
      .get().id
    // Old runs go, but never the latest success: "zu alt" and the page
    // need it, also after weeks of failed attempts.
    const keep = lastSuccessAnywhere()?.id ?? 0
    db.delete(backupRuns)
      .where(and(lte(backupRuns.id, id - keptRuns), ne(backupRuns.id, keep)))
      .run()
    const state = {
      startedAt,
      trigger,
      way,
      done: 0,
      total: 0,
      controller,
      work: Promise.resolve(),
    }
    running = state
    const ownUnfinished = new Set(
      db
        .select({ stand: backupRuns.stand })
        .from(backupRuns)
        .where(
          and(eq(backupRuns.status, 'failed'), isNotNull(backupRuns.stand)),
        )
        .orderBy(desc(backupRuns.id))
        .limit(100)
        .all()
        .map(({ stand }) => stand!),
    )
    state.work = (async () => {
      let published = false
      function recordFailure(kind: BackupErrorKind) {
        db.update(backupRuns)
          .set({
            status: 'failed',
            errorKind: kind,
            finishedAt: now().toISOString(),
          })
          .where(eq(backupRuns.id, id))
          .run()
        // Only the kind: messages of the target may name files.
        logger.warn({ code: 'BACKUP_FAILED', kind })
      }
      try {
        if (!way || destination === null)
          throw new BackupError('not-configured')
        const session = await way.target(settings).open(controller.signal)
        // Stopping PostFuchs ends a transfer that is under way.
        const closeOnAbort = () => void session.close().catch(() => undefined)
        controller.signal.addEventListener('abort', closeOnAbort, {
          once: true,
        })
        // A clean-up that fails before it decides proves nothing about the
        // stands: an earlier hold then stays shown.
        const success = lastSuccess(settings)
        const heldBefore = success ? pruneHoldOf(success) : null
        let storedHold = heldBefore
        function storeHold(held: PruneHold | null) {
          if (held === storedHold) return
          db.update(backupRuns)
            .set({ pruneHeld: held !== null, pruneHeldReason: held })
            .where(eq(backupRuns.id, id))
            .run()
          storedHold = held
        }
        try {
          let damaged = new Set<string>()
          const { pruneFailed, pruneHeld, pruneChecked, readBack } =
            await runBackup({
              sqlite: options.sqlite,
              db,
              archiveDir: options.config.archiveDir,
              dataDir: options.config.dataDir,
              session,
              target: way.kind,
              retention: {
                days: settings.keepDays,
                weeks: settings.keepWeeks,
                months: settings.keepMonths,
                years: settings.keepYears,
              },
              loadReadBack: () => {
                const previous = db
                  .select({ prefix: backupReadBack.prefix })
                  .from(backupReadBack)
                  .where(eq(backupReadBack.target, destination))
                  .get()
                damaged = new Set(
                  db
                    .select({ sha256: backupDamagedCopies.sha256 })
                    .from(backupDamagedCopies)
                    .where(eq(backupDamagedCopies.target, destination))
                    .all()
                    .map(({ sha256 }) => sha256),
                )
                return {
                  prefix: nextReadBackPrefix(previous?.prefix ?? null),
                  damaged,
                }
              },
              now,
              signal: controller.signal,
              ownUnfinished,
              onStand: (stand) =>
                db
                  .update(backupRuns)
                  .set({ stand })
                  .where(eq(backupRuns.id, id))
                  .run(),
              onProgress: (done, total) => {
                state.done = done
                state.total = total
              },
              onPublished: (result) => {
                const finishedAt = now().toISOString()
                db.transaction((tx) => {
                  tx.update(backupRuns)
                    .set({
                      status: 'success',
                      finishedAt,
                      files: result.files,
                      uploadedFiles: result.uploadedFiles,
                      uploadedBytes: result.uploadedBytes,
                      skippedFiles: result.skippedFiles,
                      damagedCopies: 0,
                      repairedCopies: 0,
                      // Until this run's clean-up has decided, an earlier hold
                      // stays shown, even if PostFuchs stops in between.
                      pruneHeld: heldBefore !== null,
                      pruneHeldReason: heldBefore,
                    })
                    .where(eq(backupRuns.id, id))
                    .run()
                })
                published = true
                if (result.skippedFiles > 0)
                  logger.warn({
                    code: 'BACKUP_FILES_SKIPPED',
                    files: result.skippedFiles,
                  })
                logger.info({
                  code: 'BACKUP_DONE',
                  files: result.files,
                  uploadedFiles: result.uploadedFiles,
                })
              },
              onPruneHeld: (reason) => {
                if (!published) return
                logger.warn({ code: 'BACKUP_PRUNE_HELD' })
                storeHold(reason)
              },
            })
          if (pruneFailed) logger.warn({ code: 'BACKUP_PRUNE_FAILED' })
          // A clean-up that found every stand it expected withdraws a hold
          // over the list (#264), even if it fails later on; one over the
          // clock stays until a clean-up decides again.
          const listingCleared =
            pruneChecked && (heldBefore === 'listing' || heldBefore === 'own')
          storeHold(
            pruneHeld ?? (pruneFailed && !listingCleared ? heldBefore : null),
          )
          if (!readBack.completed)
            logger.warn({
              code: 'BACKUP_READ_BACK_INCOMPLETE',
              error: readBack.error,
            })
          if (readBack.prefix === null || readBack.aborted) return
          const checkedAt = now().toISOString()
          if (controller.signal.aborted) return

          const remaining = new Set(readBack.damaged)
          db.transaction((tx) => {
            for (const sha256 of damaged) {
              if (!remaining.has(sha256))
                tx.delete(backupDamagedCopies)
                  .where(
                    and(
                      eq(backupDamagedCopies.target, destination),
                      eq(backupDamagedCopies.sha256, sha256),
                    ),
                  )
                  .run()
            }
            for (const sha256 of remaining) {
              if (!damaged.has(sha256))
                tx.insert(backupDamagedCopies)
                  .values({ target: destination, sha256, foundAt: checkedAt })
                  .run()
            }
            tx.insert(backupReadBack)
              .values({
                target: destination,
                prefix: readBack.prefix,
                repairedCopies: readBack.repairedCopies,
                updatedAt: checkedAt,
              })
              .onConflictDoUpdate({
                target: backupReadBack.target,
                set: {
                  prefix: readBack.prefix,
                  repairedCopies: readBack.repairedCopies,
                  updatedAt: checkedAt,
                },
              })
              .run()
            tx.update(backupRuns)
              .set({
                damagedCopies: readBack.damagedCopies,
                repairedCopies: readBack.repairedCopies,
              })
              .where(eq(backupRuns.id, id))
              .run()
          })
          if (
            readBack.damagedCopies > 0 ||
            readBack.repairedCopies > 0 ||
            remaining.size > 0
          )
            logger.warn({
              code: 'BACKUP_DAMAGED_COPIES',
              copies: readBack.damagedCopies,
              repaired: readBack.repairedCopies,
              remaining: remaining.size,
            })
        } finally {
          controller.signal.removeEventListener('abort', closeOnAbort)
          await session.close().catch(() => undefined)
        }
      } catch (error) {
        const kind: BackupErrorKind = controller.signal.aborted
          ? 'interrupted'
          : error instanceof BackupError
            ? error.kind
            : 'failed'
        if (published) {
          logger.warn({ code: 'BACKUP_READ_BACK_INCOMPLETE', error: kind })
          return
        }
        recordFailure(kind)
      } finally {
        if (running === state) running = undefined
      }
    })()
    return state.work
  }

  /** Starts a run; a failure to even record it is logged, never thrown. */
  function start(trigger: BackupTrigger) {
    execute(trigger).catch(() => {
      running = undefined
      logger.error({ code: 'BACKUP_FAILED', kind: 'failed' })
    })
  }

  function tick() {
    if (stopped || running) return
    const settings = row()
    const next = nextAttempt(settings)
    if (next && next.getTime() <= now().getTime()) start('zeitplan')
  }

  return {
    status,

    /** The settings that determine how long deleted letters stay in backups. */
    retention() {
      const settings = row()
      return {
        enabled: settings.enabled,
        keepDays: settings.keepDays,
        keepWeeks: settings.keepWeeks,
        keepMonths: settings.keepMonths,
        keepYears: settings.keepYears,
      }
    },

    async updateSettings(
      update: BackupSettingsUpdate | BackupSettingsPatch,
      accountId: number,
    ) {
      const current = row()
      const targetUpdate = 'target' in update ? update : undefined
      const preferences = 'target' in update ? undefined : update
      if (preferences?.enabled === true && !current.enabled) {
        // Without a way the switch would say "on" while nothing ever runs.
        if (current.target === null)
          throw new BackupSettingsError('backup-target-required')
        wayFor(current)?.validateStoredTarget(current)
      }
      const changes = targetUpdate
        ? ways
            .map((way) => way.prepareUpdate?.(targetUpdate, current))
            .filter((change) => change !== undefined)
        : []
      const accessChanged =
        (targetUpdate !== undefined &&
          targetUpdate.target !== current.target) ||
        changes.some((change) => change.accessChanged())
      const values: Partial<SettingsRow> = {
        ...preferences,
        ...(preferences?.enabled === true &&
          !current.enabled && { enabledAt: now().toISOString() }),
        ...(targetUpdate && { target: targetUpdate.target }),
        ...(accessChanged && { accessChangedAt: now().toISOString() }),
        updatedAt: now().toISOString(),
        updatedByAccountId: accountId,
      }
      for (const change of changes) Object.assign(values, change.values())
      save(values)
      for (const change of changes) change.saved?.()
      await stopRevokedRun(current, { ...current, ...values })
      return status()
    },

    fetchHostKey: sftp.fetchHostKey,
    confirmHostKey: sftp.confirmHostKey,

    fetchCertificate(kind: BackupCertificateWay) {
      return remote[kind].fetchCertificate()
    },

    async confirmCertificate(
      kind: BackupCertificateWay,
      fingerprint: string,
      accountId: number,
    ) {
      const current = row()
      if (!remote[kind].confirmCertificate(fingerprint, accountId)) return false
      await stopRevokedRun(current, row())
      return true
    },

    /** "Verbindung prüfen": connects and writes and removes a small file. */
    async check(): Promise<BackupCheckResult> {
      const settings = row()
      const controller = new AbortController()
      const entry = {
        way: wayFor(settings),
        controller,
        work: Promise.resolve() as Promise<unknown>,
      }
      checks.add(entry)
      const work = checkConnection(settings, controller.signal)
      entry.work = work.catch(() => undefined)
      try {
        return await work
      } finally {
        checks.delete(entry)
      }
    },

    /** "Jetzt sichern". */
    runNow(): 'started' | 'running' | 'not-configured' {
      if (running || stopped) return 'running'
      if (!configured(row())) return 'not-configured'
      start('hand')
      return 'started'
    },

    /** Checks the schedule now (the timer does it every minute). */
    tick,

    /** Waits for the current run, if any (tests). */
    async idle() {
      await running?.work
    },

    async start() {
      // Runs cut short by a stop or crash.
      db.update(backupRuns)
        .set({
          status: 'failed',
          errorKind: 'interrupted',
          finishedAt: now().toISOString(),
        })
        .where(eq(backupRuns.status, 'running'))
        .run()
      for (const name of await readdir(options.config.dataDir).catch(
        () => [] as string[],
      )) {
        // Also a journal or WAL file left without its database copy.
        if (name.startsWith(databaseCopyPrefix))
          await rm(join(options.config.dataDir, name), { force: true })
      }
      await removeRestoreDownloads(options.config.dataDir)
      if (tickMs > 0) {
        timer = setInterval(tick, tickMs)
        timer.unref()
      }
    },

    async stop() {
      stopped = true
      if (timer) clearInterval(timer)
      running?.controller.abort()
      await running?.work
    },
  }
}

export type BackupService = ReturnType<typeof createBackupService>
