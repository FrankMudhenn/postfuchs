import type {
  CalendarErrorCode,
  CalendarSettingsPatch,
  CalendarSettingsUpdate,
  CalendarStatus,
  CalendarTest,
  CalendarTestResult,
  TaskKind,
} from '@postfuchs/shared'
import type { FastifyBaseLogger } from 'fastify'
import { loadDataSecret } from '../auth/secret.js'
import { localToday } from '../calendar.js'
import { Secret } from '../config.js'
import type { openDatabase } from '../database.js'
import { createSecretBox } from '../settings/secret-box.js'
import { parseCalendarAddress, sameService } from './address.js'
import { createCalDavClient, eventUid } from './client.js'
import { CalDavError, concernsEntry, stopsSync } from './errors.js'
import {
  createCalDavHttp,
  SendCancelled,
  type CalDavAccess,
  type NetworkOptions,
} from './http.js'
import {
  createCalendarStore,
  entryHref,
  entryUid,
  taskOfEntryName,
  type CalendarEntryRow,
  type CalendarSettingsRow,
  type WantedEntry,
} from './store.js'

/** Requests in one round at most; the next round follows right after. */
const requestsPerRound = 200
/** A refused entry is tried this often, then only after it changes. */
const maxEntryFailures = 5
/** Waits after passing errors (no answer, server error), in minutes. */
const retryMinutes = [1, 2, 5, 15, 30, 60, 120, 240, 360]
const sweepEveryMs = 24 * 60 * 60_000

export class CalendarSettingsError extends Error {
  constructor(
    readonly reason:
      | CalendarErrorCode
      | 'needs-calendar'
      | 'needs-password'
      | 'old-entries'
      | 'removing',
  ) {
    super(reason)
  }
}

export interface CalendarServiceOptions {
  database: ReturnType<typeof openDatabase>
  dataDir: string
  logger: FastifyBaseLogger
  now?: () => Date
  network?: NetworkOptions
  onPermissionsFixed?: (fileName: string) => void
  /** Round every so often; 0 turns the timer off (tests). */
  tickMs?: number
  /** Wait after a change before the round starts. */
  nudgeDelayMs?: number
}

class Abort extends Error {}

/**
 * The calendar connection (#127). PostFuchs keeps one entry per open task
 * with a day in the chosen calendar and changes or removes it with the
 * task. It works by comparing: each round it works out how every task
 * should stand in the calendar and writes only the differences, one request
 * after the other. Nothing in the handling of letters waits for it; changes
 * only nudge it. Only entries under this installation's own names with its
 * own UID are ever changed or removed.
 */
export function createCalendarService(options: CalendarServiceOptions) {
  const { logger } = options
  const now = options.now ?? (() => new Date())
  const store = createCalendarStore(options.database.sqlite)
  const stopController = new AbortController()
  const network = createCalDavHttp({
    ...options.network,
    signal: stopController.signal,
  })
  const client = createCalDavClient(network)
  const box = createSecretBox(
    loadDataSecret(
      options.dataDir,
      'calendar-key-secret',
      'Der Schlüssel für die Zugangsdaten des Kalenders ist ungültig.',
      options.onPermissionsFixed,
    ),
  )
  const tickMs = options.tickMs ?? 60_000
  const nudgeDelayMs = options.nudgeDelayMs ?? 2_000

  // The password is bound to the server, the user name and, when the
  // calendar lies on another host of the service, to that host too: a
  // stored password never goes to another machine than the ones it was
  // typed for. Pointing the calendar elsewhere needs the password again.
  const purpose = (
    serverUrl: string,
    username: string,
    calendarUrl: string,
  ) => {
    const origin = (url: string) => {
      try {
        return parseCalendarAddress(url).origin
      } catch {
        return ''
      }
    }
    const server = origin(serverUrl)
    // A stored calendar address that does not pass the check never opens
    // the password (it is never stored that way).
    const calendar =
      calendarUrl === '' ? '' : origin(calendarUrl) || '\0invalid-calendar'
    return `postfuchs-calendar-password:${server}\0${username}\0${
      calendar === server ? '' : calendar
    }`
  }

  function access(settings: CalendarSettingsRow): CalDavAccess | undefined {
    if (settings.passwordEncrypted === null) return undefined
    const password = box.open(
      purpose(settings.serverUrl, settings.username, settings.calendarUrl),
      settings.passwordEncrypted,
    )
    if (!password) return undefined
    return {
      username: settings.username,
      password,
      allowHomeNetwork: settings.allowHomeNetwork,
    }
  }

  /** Bumped whenever the settings change; a running round then stops. */
  let generation = 0
  let running: Promise<void> | undefined
  let removing: { done: number; total: number } | undefined
  let again = false
  let timer: ReturnType<typeof setInterval> | undefined
  let nudgeTimer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  /** Requests that went through in the current round. */
  let progress = 0
  /** Passing errors of single entries in a row since the last success. */
  let troubles = 0
  /** Three in a row stand for the server, not for the entries. */
  const maxTroublesInRow = 3

  function advance() {
    progress++
    troubles = 0
  }
  /** Calendars the connection test found (for hosts other than the server). */
  const discovered = new Map<string, Set<string>>()
  const connectionKey = (serverUrl: string, username: string) =>
    purpose(serverUrl, username, '')
  /** "Jetzt übertragen" asked while a round ran: the next one skips the wait. */
  let forceRequested = false

  /**
   * A refused entry (not a passing error) tried often enough: left alone
   * until it changes.
   */
  function givenUp(row: CalendarEntryRow) {
    return (
      row.failures >= maxEntryFailures &&
      row.lastErrorCode !== null &&
      concernsEntry(row.lastErrorCode)
    )
  }

  function iso(date: Date) {
    return date.toISOString()
  }

  function minutesLater(minutes: number) {
    return iso(new Date(now().getTime() + minutes * 60_000))
  }

  function logError(code: CalendarErrorCode) {
    // Only the fixed code: never an address, name, title or server answer.
    logger.warn({ code: 'CALENDAR_SYNC_ERROR', error: code })
  }

  function fail(code: CalendarErrorCode) {
    const settings = store.settings()
    if (!settings) return
    logError(code)
    if (stopsSync(code)) {
      store.updateSettings({
        stoppedReason: code,
        lastErrorCode: code,
        lastErrorAt: iso(now()),
      })
      return
    }
    const count = settings.retryCount + 1
    store.updateSettings({
      retryCount: count,
      retryAt: minutesLater(
        retryMinutes[Math.min(count, retryMinutes.length) - 1]!,
      ),
      lastErrorCode: code,
      lastErrorAt: iso(now()),
    })
  }

  function ready(settings: CalendarSettingsRow | undefined) {
    return (
      settings !== undefined &&
      settings.enabled &&
      settings.calendarUrl !== '' &&
      settings.stoppedReason === null
    )
  }

  /** Throws Abort when the round has to end (settings changed, closing). */
  function makeBudget(started: number) {
    let left = requestsPerRound
    return () => {
      if (stopped || generation !== started) throw new Abort()
      if (left-- <= 0) {
        // Only go on at once if something moved; otherwise wait for the
        // next round, so entries that get nowhere never spin.
        if (progress > 0) again = true
        throw new Abort()
      }
    }
  }

  /** What lies at `href` belongs to this task of this installation. */
  async function ownAt(
    href: URL,
    uid: string,
    account: CalDavAccess,
    // The same check right before sending as for the change it prepares.
    guard: () => void,
  ) {
    const existing = await client.get(href, account, guard)
    if (existing === null) return null
    return eventUid(existing.ics) === uid ? existing : 'foreign'
  }

  async function write(
    settings: CalendarSettingsRow,
    account: CalDavAccess,
    wanted: WantedEntry,
    row: CalendarEntryRow | undefined,
    spend: () => void,
  ) {
    // Asked before and again right before the request goes out (after the
    // name lookup): the letter may have become private meanwhile, and a
    // file made from a normal letter must not go out for a private one.
    const started = generation
    const unchanged = () => {
      const source = store.sourceOf(wanted.taskId)
      // The settings as they are now, not as the round began; a change of
      // them (also switching off) cancels what is not sent yet.
      const current = store.settings()
      return (
        generation === started &&
        !stopped &&
        source !== undefined &&
        current?.enabled === true &&
        source === wanted.source &&
        current !== undefined &&
        current.calendarUrl === settings.calendarUrl &&
        (current.includePrivate || source === 'scan')
      )
    }
    const guard = () => {
      if (!unchanged()) throw new SendCancelled()
    }
    if (!unchanged()) return
    store.remember(wanted.taskId, settings.calendarUrl, wanted.href)
    // Always the name worked out from the chosen calendar, never a stored
    // address: the password goes only where it is bound.
    const href = wanted.href
    const file = wanted.file(now())
    try {
      spend()
      let result = await client.put(
        href,
        file,
        row?.etag ? { etag: row.etag } : { create: true },
        account,
        guard,
      )
      if (result === 'taken') {
        spend()
        const existing = await ownAt(href, wanted.uid, account, guard)
        if (existing === 'foreign') throw new CalDavError('foreign-entry')
        spend()
        result = await client.put(
          href,
          file,
          existing?.etag ? { etag: existing.etag } : { create: true },
          account,
          guard,
        )
        // Changed again in between: tried again later.
        if (result === 'taken') {
          store.unsure(wanted.taskId)
          throw new CalDavError('bad-response')
        }
      }
      store.written(wanted.taskId, result.etag, wanted.hash)
      advance()
    } catch (error) {
      // Not sent: the next round works it out anew.
      if (error instanceof SendCancelled) return
      if (!(error instanceof CalDavError)) throw error
      if (concernsEntry(error.code)) {
        logError(error.code)
        const failures = row?.failedHash === wanted.hash ? row.failures + 1 : 1
        store.refused(
          wanted.taskId,
          wanted.hash,
          error.code,
          failures >= maxEntryFailures
            ? null
            : minutesLater(retryMinutes[failures - 1]!),
        )
        return
      }
      entryTrouble(error, wanted.taskId, wanted.hash, row)
    }
  }

  /**
   * A passing error of one entry while others went through in this round
   * (the server works, but not for this one): that entry waits, the others
   * go on. Before anything went through, the error stands for the server
   * and ends the round.
   */
  function entryTrouble(
    error: CalDavError,
    taskId: number,
    hash: string,
    row: CalendarEntryRow | undefined,
  ) {
    if (stopsSync(error.code) || progress === 0 || stopped) throw error
    const failures = row?.failedHash === hash ? row.failures + 1 : 1
    store.refused(
      taskId,
      hash,
      error.code,
      minutesLater(retryMinutes[Math.min(failures, retryMinutes.length) - 1]!),
    )
    // Several in a row stand for the server: the round ends, and this
    // entry waits as well.
    if (++troubles >= maxTroublesInRow) throw error
    logError(error.code)
  }

  /** Stands for "remove" in `failed_hash` of an entry waiting to go. */
  const removal = 'remove'

  async function remove(
    settings: CalendarSettingsRow,
    account: CalDavAccess,
    row: CalendarEntryRow,
    spend: () => void,
  ) {
    try {
      await removeOnce(settings, account, row, spend)
    } catch (error) {
      // Not sent: the next round works it out anew.
      if (error instanceof SendCancelled) return
      if (!(error instanceof CalDavError)) throw error
      entryTrouble(error, row.taskId, removal, row)
    }
  }

  async function removeOnce(
    settings: CalendarSettingsRow,
    account: CalDavAccess,
    row: CalendarEntryRow,
    spend: () => void,
  ) {
    // Right before a removal goes out: the round still counts and the
    // calendar is the same (switching calendars leaves the old entries).
    const started = generation
    const guard = () => {
      if (
        generation !== started ||
        stopped ||
        store.settings()?.calendarUrl !== settings.calendarUrl
      )
        throw new SendCancelled()
    }
    const href = entryHref(
      settings.calendarUrl,
      settings.installationKey,
      row.taskId,
    )
    const uid = entryUid(settings.installationKey, row.taskId)
    let etag = row.etag
    if (etag === null) {
      // Never confirmed: remove only what is ours.
      spend()
      const existing = await ownAt(href, uid, account, guard)
      if (existing === null || existing === 'foreign') {
        store.forget(row.taskId)
        return
      }
      // Without an ETag the removal could hit a version changed after the
      // check: left for later instead.
      if (existing.etag === null) throw new CalDavError('bad-response')
      etag = existing.etag
    }
    spend()
    let result = await client.remove(href, etag, account, guard)
    if (result === 'taken') {
      spend()
      const existing = await ownAt(href, uid, account, guard)
      if (existing === null || existing === 'foreign') {
        store.forget(row.taskId)
        return
      }
      if (existing.etag === null) throw new CalDavError('bad-response')
      spend()
      result = await client.remove(href, existing.etag, account, guard)
      if (result === 'taken') throw new CalDavError('bad-response')
    }
    store.forget(row.taskId)
    advance()
  }

  /**
   * Looks through the calendar for entries under this installation's names
   * that PostFuchs has no record of (e.g. after restoring an older backup)
   * and records them, so they are taken over or removed; their UID is
   * checked before anything is changed.
   */
  /**
   * Right before a request of a round goes out: the round still counts
   * (no change of the settings since) and PostFuchs is not shutting down.
   */
  function sendGuard(started: number) {
    return () => {
      if (generation !== started || stopped) throw new SendCancelled()
    }
  }

  async function sweep(
    settings: CalendarSettingsRow,
    account: CalDavAccess,
    spend: () => void,
    guard: () => void,
    /** "Alle entfernen": a failed search is an error, not skipped. */
    strict = false,
  ) {
    spend()
    let listed: Awaited<ReturnType<typeof client.list>>
    try {
      listed = await client.list(new URL(settings.calendarUrl), account, guard)
    } catch (error) {
      // A listing too big or too slow must not hold up the entries: the
      // search waits for its next turn. Errors that stop everything stop.
      if (
        !(error instanceof CalDavError) ||
        stopsSync(error.code) ||
        stopped ||
        strict
      )
        throw error
      logError(error.code)
      spend()
      store.updateSettings({ lastSweepAt: iso(now()) })
      return
    }
    advance()
    for (const { href } of listed) {
      const taskId = taskOfEntryName(settings.installationKey, href)
      if (taskId === undefined) continue
      // Only the name PostFuchs would give this task in this calendar.
      const own = entryHref(
        settings.calendarUrl,
        settings.installationKey,
        taskId,
      )
      if (own.href !== href.href || store.entry(taskId)) continue
      store.remember(taskId, settings.calendarUrl, own)
    }
    // Not for a calendar chosen while the listing ran.
    spend()
    // Entries PostFuchs counts as written but that are missing or changed
    // in the calendar (e.g. after restoring an older backup) are written
    // again; their UID is checked first as always.
    const etags = new Map(listed.map(({ href, etag }) => [href.href, etag]))
    for (const row of store.entries()) {
      if (row.calendarUrl !== settings.calendarUrl || row.contentHash === null)
        continue
      const own = entryHref(
        settings.calendarUrl,
        settings.installationKey,
        row.taskId,
      ).href
      const etag = etags.get(own)
      // No ETag in the listing counts as unknown: read and checked first.
      if (
        etag === undefined ||
        etag === null ||
        row.etag === null ||
        etag !== row.etag
      )
        store.unsure(row.taskId)
    }
    store.updateSettings({ lastSweepAt: iso(now()) })
  }

  /** `force`: also during the wait after an error ("Jetzt übertragen"). */
  async function round(forced = false) {
    const force = forced || forceRequested
    forceRequested = false
    const settings = store.settings()
    if (!ready(settings) || !settings) return
    if (!force && settings.retryAt !== null && settings.retryAt > iso(now()))
      return
    const account = access(settings)
    if (!account) {
      fail('password-unreadable')
      return
    }
    const started = generation
    progress = 0
    troubles = 0
    const spend = makeBudget(started)
    store.forgetOtherCalendars(settings.calendarUrl)
    try {
      if (
        settings.lastSweepAt === null ||
        now().getTime() - Date.parse(settings.lastSweepAt) >= sweepEveryMs
      )
        await sweep(settings, account, spend, sendGuard(started))
      // Before the first entry: one short question whether the calendar
      // answers at all. After that an error of a single entry is that
      // entry's, and the others go on (entryTrouble).
      const reach = async () => {
        if (progress > 0) return
        spend()
        await client.probe(
          new URL(settings.calendarUrl),
          account,
          sendGuard(started),
        )
        advance()
      }
      const wanted = store.wanted(
        settings,
        localToday(now()),
        options.database.db,
      )
      const nowIso = iso(now())
      // Removals and changes first (a letter that became private leaves
      // the calendar soonest), then new entries; entries that failed
      // before come last, so they never keep the others waiting.
      const rows = store.entries()
      const known = new Set(rows.map((row) => row.taskId))
      const handle = async (row: CalendarEntryRow) => {
        const entry = wanted.get(row.taskId)
        if (!entry) {
          if (
            row.failedHash === removal &&
            row.retryAt !== null &&
            row.retryAt > nowIso
          )
            return
          await reach()
          await remove(settings, account, row, spend)
          return
        }
        if (row.contentHash === entry.hash) return
        if (
          row.failedHash === entry.hash &&
          (givenUp(row) || (row.retryAt !== null && row.retryAt > nowIso))
        )
          return
        await reach()
        await write(settings, account, entry, row, spend)
      }
      for (const row of rows.filter((row) => row.lastErrorCode === null))
        await handle(row)
      for (const entry of wanted.values()) {
        if (known.has(entry.taskId)) continue
        await reach()
        await write(settings, account, entry, undefined, spend)
      }
      for (const row of rows.filter((row) => row.lastErrorCode !== null))
        await handle(row)
      store.updateSettings({
        retryCount: 0,
        retryAt: null,
        lastErrorCode: null,
        lastErrorAt: null,
        lastSuccessAt: iso(now()),
      })
    } catch (error) {
      if (error instanceof Abort || error instanceof SendCancelled) return
      if (error instanceof CalDavError) {
        // Settings changed while the request ran, or PostFuchs is shutting
        // down (which ends the request): its error is stale.
        if (generation === started && !stopped) fail(error.code)
        return
      }
      throw error
    }
  }

  /** Rounds one after the other; asked during one, another follows. */
  function run(work: () => Promise<void>) {
    if (running) {
      again = true
      return running
    }
    return exclusive(async () => {
      do {
        again = false
        await work()
      } while (again && !stopped && !removing)
    })
  }

  /** Runs `work` alone, after whatever runs now. */
  async function exclusive(work: () => Promise<void>) {
    while (running) await running
    running = (async () => {
      try {
        await work()
      } catch (error) {
        // A fault of PostFuchs itself: logged with its type only.
        logger.error(
          { code: 'CALENDAR_SYNC_FAILED', error: (error as Error)?.name },
          'Der Kalender-Abgleich ist gescheitert.',
        )
      } finally {
        running = undefined
      }
    })()
    return running
  }

  function nudge() {
    if (stopped || removing) return
    if (nudgeTimer) return
    nudgeTimer = setTimeout(() => {
      nudgeTimer = undefined
      if (!stopped && !removing) void run(round)
    }, nudgeDelayMs)
    nudgeTimer.unref?.()
  }

  function changed() {
    generation++
  }

  async function removeAllWork() {
    const settings = store.settings()
    if (!settings || settings.calendarUrl === '') return
    const account = access(settings)
    if (!account) {
      fail('password-unreadable')
      return
    }
    const started = generation
    let left = Number.POSITIVE_INFINITY
    const spend = () => {
      if (stopped || generation !== started) throw new Abort()
      if (left-- <= 0) throw new Abort()
    }
    progress = 0
    troubles = 0
    try {
      await sweep(settings, account, spend, sendGuard(started), true)
      const rows = store
        .entries()
        .filter((row) => row.calendarUrl === settings.calendarUrl)
      removing = { done: 0, total: rows.length }
      for (const row of rows) {
        await remove(settings, account, row, spend)
        removing.done++
      }
      // Entries a passing error kept: said, not hidden behind "done".
      const kept = store
        .entries()
        .filter((row) => row.calendarUrl === settings.calendarUrl)
      store.updateSettings(
        kept.length === 0
          ? { lastErrorCode: null, lastErrorAt: null }
          : {
              lastErrorCode: kept[0]!.lastErrorCode ?? 'bad-response',
              lastErrorAt: iso(now()),
            },
      )
    } catch (error) {
      if (error instanceof Abort || error instanceof SendCancelled || stopped)
        return
      if (error instanceof CalDavError) {
        logError(error.code)
        store.updateSettings({
          lastErrorCode: error.code,
          lastErrorAt: iso(now()),
          ...(stopsSync(error.code) && { stoppedReason: error.code }),
        })
        return
      }
      throw error
    }
  }

  function status(): CalendarStatus {
    const settings = store.settings()
    if (!settings)
      return {
        configured: false,
        enabled: false,
        serverUrl: '',
        username: '',
        hasPassword: false,
        calendarUrl: '',
        calendarName: '',
        allowHomeNetwork: false,
        includePrivate: false,
        kinds: ['termin', 'frist', 'einreichen', 'wiedervorlage'],
        reminderTerminDays: 1,
        reminderFristDays: 3,
        state: 'off',
        error: null,
        errorAt: null,
        lastSuccessAt: null,
        entryCount: 0,
        pendingCount: 0,
        failedCount: 0,
      }
    const rows = store
      .entries()
      .filter((row) => row.calendarUrl === settings.calendarUrl)
    const wanted = settings.enabled
      ? store.wanted(settings, localToday(now()), options.database.db)
      : new Map<number, WantedEntry>()
    let pending = 0
    let failed = 0
    for (const row of rows) {
      const entry = wanted.get(row.taskId)
      wanted.delete(row.taskId)
      if (entry && row.contentHash === entry.hash) continue
      if (!settings.enabled) continue
      if (entry && row.failedHash === entry.hash && givenUp(row)) failed++
      else pending++
    }
    pending += wanted.size
    const configured = settings.calendarUrl !== ''
    const hasPassword = access(settings) !== undefined
    const error =
      settings.passwordEncrypted !== null && !hasPassword
        ? 'password-unreadable'
        : (settings.stoppedReason ?? settings.lastErrorCode)
    return {
      configured,
      enabled: settings.enabled,
      serverUrl: settings.serverUrl,
      username: settings.username,
      hasPassword,
      calendarUrl: settings.calendarUrl,
      calendarName: settings.calendarName,
      allowHomeNetwork: settings.allowHomeNetwork,
      includePrivate: settings.includePrivate,
      kinds: settings.kinds,
      reminderTerminDays: settings.reminderTerminDays,
      reminderFristDays: settings.reminderFristDays,
      state: removing
        ? 'removing'
        : !settings.enabled || !configured
          ? 'off'
          : settings.stoppedReason !== null || error === 'password-unreadable'
            ? 'stopped'
            : pending > 0
              ? 'pending'
              : 'ok',
      error,
      errorAt: error === null ? null : settings.lastErrorAt,
      lastSuccessAt: settings.lastSuccessAt,
      entryCount: rows.filter((row) => row.contentHash !== null).length,
      pendingCount: pending,
      failedCount: failed,
    }
  }

  return {
    status,
    nudge,

    start() {
      if (tickMs > 0) {
        timer = setInterval(() => {
          if (!removing) void run(round)
        }, tickMs)
        timer.unref?.()
      }
      void run(round)
    },

    async stop() {
      stopped = true
      if (timer) clearInterval(timer)
      if (nudgeTimer) clearTimeout(nudgeTimer)
      stopController.abort()
      await running
    },

    /**
     * One round now and its end. `force` ("Jetzt übertragen") also skips
     * the wait after a passing error; a stop still holds.
     */
    async syncNow(force = false) {
      if (removing) return
      if (force) forceRequested = true
      await run(round)
    },

    async test(input: CalendarTest): Promise<CalendarTestResult> {
      const settings = store.settings()
      // Opens only for the server, user name and calendar it was stored for.
      const stored =
        settings?.passwordEncrypted != null
          ? box.open(
              purpose(input.serverUrl, input.username, settings.calendarUrl),
              settings.passwordEncrypted,
            )
          : undefined
      const password =
        input.password !== undefined ? new Secret(input.password) : stored
      if (!password) throw new CalendarSettingsError('needs-password')
      // The stored access itself was tested (left out or typed the same).
      const storedAccess =
        stored !== undefined && stored.reveal() === password.reveal()
      try {
        const calendars = await client.discover(input.serverUrl, {
          username: input.username,
          password,
          allowHomeNetwork: settings?.allowHomeNetwork ?? false,
        })
        // The stored access works again: go on where it stopped.
        if (
          settings &&
          storedAccess &&
          (settings.retryAt !== null ||
            (settings.stoppedReason !== null &&
              settings.stoppedReason !== 'calendar-missing'))
        ) {
          changed()
          store.updateSettings({
            stoppedReason: null,
            retryAt: null,
            retryCount: 0,
            lastErrorCode: null,
            lastErrorAt: null,
          })
          nudge()
        }
        if (
          settings?.stoppedReason === 'calendar-missing' &&
          storedAccess &&
          calendars.some(({ url }) => url === settings.calendarUrl)
        ) {
          changed()
          store.updateSettings({
            stoppedReason: null,
            retryAt: null,
            retryCount: 0,
            lastErrorCode: null,
          })
          nudge()
        }
        // Calendars on another host than the server may only be chosen
        // when a search of this server named them.
        if (discovered.size > 50) discovered.clear()
        discovered.set(
          connectionKey(input.serverUrl, input.username),
          new Set(calendars.map(({ url }) => url)),
        )
        return { ok: true, calendars }
      } catch (error) {
        if (error instanceof CalDavError)
          return { ok: false, error: error.code }
        throw error
      }
    },

    save(
      change: CalendarSettingsUpdate | CalendarSettingsPatch,
      accountId: number,
    ) {
      if (removing) throw new CalendarSettingsError('removing')
      const connection = 'serverUrl' in change ? change : undefined
      const preferences = 'serverUrl' in change ? undefined : change
      const saved = store.settings()
      const current = saved ?? status()
      const update = { ...current, ...connection, ...preferences }
      let server: URL | undefined
      try {
        // Preferences such as home-network access can be saved before setup.
        if (connection || update.serverUrl !== '')
          server = parseCalendarAddress(update.serverUrl)
      } catch {
        throw new CalendarSettingsError('address-invalid')
      }
      if (update.calendarUrl !== '') {
        let calendar: URL
        try {
          calendar = parseCalendarAddress(update.calendarUrl)
        } catch {
          throw new CalendarSettingsError('address-invalid')
        }
        if (!server || !sameService(server, calendar))
          throw new CalendarSettingsError('address-invalid')
      }
      const before = saved ?? store.ensureSettings(now())
      const purposeBefore = purpose(
        before.serverUrl,
        before.username,
        before.calendarUrl,
      )
      const purposeAfter = purpose(
        update.serverUrl,
        update.username,
        update.calendarUrl,
      )
      const serverChanged = purposeBefore !== purposeAfter
      const passwordEncrypted =
        update.password !== undefined
          ? box.seal(purposeAfter, new Secret(update.password))
          : serverChanged
            ? null
            : before.passwordEncrypted
      if (update.enabled && update.calendarUrl === '')
        throw new CalendarSettingsError('needs-calendar')
      // A stored password that no longer opens (e.g. after a restore with
      // a new key) counts as none.
      if (
        update.enabled &&
        (passwordEncrypted === null ||
          !box.open(purposeAfter, passwordEncrypted))
      )
        throw new CalendarSettingsError('needs-password')
      const calendarChanged = before.calendarUrl !== update.calendarUrl
      // Checked whenever the way to it changes (calendar, server, user name
      // or password), not only when the calendar does.
      const connectionChanged =
        calendarChanged ||
        connectionKey(before.serverUrl, before.username) !==
          connectionKey(update.serverUrl, update.username) ||
        update.password !== undefined
      if (
        connectionChanged &&
        update.calendarUrl !== '' &&
        new URL(update.calendarUrl).host !== server?.host &&
        !discovered
          .get(connectionKey(update.serverUrl, update.username))
          ?.has(update.calendarUrl)
      )
        throw new CalendarSettingsError('address-invalid')
      if (
        calendarChanged &&
        before.calendarUrl !== '' &&
        store.entriesIn(before.calendarUrl) > 0 &&
        update.leaveOldEntries !== true
      )
        throw new CalendarSettingsError('old-entries')
      const accessChanged =
        serverChanged ||
        calendarChanged ||
        update.password !== undefined ||
        before.allowHomeNetwork !== update.allowHomeNetwork
      const { kinds, ...fields } = preferences ?? {}
      const values: Partial<CalendarSettingsRow> = fields
      if (kinds) {
        const selected = new Set(current.kinds)
        for (const kind of Object.keys(kinds) as TaskKind[]) {
          if (kinds[kind]) selected.add(kind)
          else selected.delete(kind)
        }
        values.kinds = [...selected]
      }
      changed()
      store.updateSettings(
        {
          ...values,
          ...(connection && {
            serverUrl: update.serverUrl.trim(),
            username: update.username,
            passwordEncrypted,
            calendarUrl: update.calendarUrl,
            calendarName: update.calendarName,
          }),
          ...(accessChanged && {
            stoppedReason: null,
            retryAt: null,
            retryCount: 0,
            lastErrorCode: null,
            lastErrorAt: null,
            lastSweepAt: null,
          }),
        },
        { updatedAt: iso(now()), updatedByAccountId: accountId },
      )
      if (calendarChanged) store.forgetOtherCalendars(update.calendarUrl)
      if (accessChanged) store.resetEntryFailures()
      nudge()
      return status()
    },

    /**
     * "Alle PostFuchs-Einträge aus dem Kalender entfernen": switches the
     * connection off and removes every entry of this installation, the
     * recorded ones and those found under its own names with its own UID.
     */
    removeAll(accountId: number) {
      if (removing) throw new CalendarSettingsError('removing')
      const settings = store.settings()
      if (!settings || settings.calendarUrl === '')
        throw new CalendarSettingsError('needs-calendar')
      if (!access(settings)) throw new CalendarSettingsError('needs-password')
      changed()
      store.updateSettings(
        { enabled: false, stoppedReason: null, retryAt: null, retryCount: 0 },
        { updatedAt: iso(now()), updatedByAccountId: accountId },
      )
      removing = { done: 0, total: 0 }
      // A round still running stops at its next request.
      const work = exclusive(removeAllWork).finally(() => {
        removing = undefined
      })
      return work
    },
  }
}

export type CalendarService = ReturnType<typeof createCalendarService>
