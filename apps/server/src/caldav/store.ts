import { createHash, randomBytes } from 'node:crypto'
import {
  defaultCalendarKinds,
  taskKindSchema,
  type CalendarErrorCode,
  type TaskKind,
} from '@postfuchs/shared'
import { z } from 'zod'
import { atLocalTime } from '../calendar.js'
import type { openDatabase } from '../database.js'
import { activeDocument } from '../documents/active.js'
import { householdLanguage } from '../settings/household.js'
import { taskBoard } from '../tasks/board.js'
import { taskCalendarFile } from '../tasks/ics.js'

type Sqlite = ReturnType<typeof openDatabase>['sqlite']

export interface CalendarSettingsRow {
  installationKey: string
  enabled: boolean
  serverUrl: string
  username: string
  passwordEncrypted: string | null
  calendarUrl: string
  calendarName: string
  allowHomeNetwork: boolean
  includePrivate: boolean
  kinds: TaskKind[]
  reminderTerminDays: number
  reminderFristDays: number
  stoppedReason: CalendarErrorCode | null
  retryAt: string | null
  retryCount: number
  lastErrorCode: CalendarErrorCode | null
  lastErrorAt: string | null
  lastSuccessAt: string | null
  lastSweepAt: string | null
}

export interface CalendarEntryRow {
  taskId: number
  calendarUrl: string
  href: string
  etag: string | null
  contentHash: string | null
  failedHash: string | null
  failures: number
  retryAt: string | null
  lastErrorCode: CalendarErrorCode | null
}

/** One task as it should stand in the calendar. */
export interface WantedEntry {
  taskId: number
  uid: string
  href: URL
  hash: string
  /** The file with the current DTSTAMP. */
  file: (now: Date) => string
  /** Where its letter came from when the file was made. */
  source: string
}

const kindsSchema = z.array(taskKindSchema)

const settingsColumns = `installation_key AS installationKey, enabled,
  server_url AS serverUrl, username, password_encrypted AS passwordEncrypted,
  calendar_url AS calendarUrl, calendar_name AS calendarName,
  allow_home_network AS allowHomeNetwork, include_private AS includePrivate,
  kinds, reminder_termin_days AS reminderTerminDays,
  reminder_frist_days AS reminderFristDays, stopped_reason AS stoppedReason,
  retry_at AS retryAt, retry_count AS retryCount,
  last_error_code AS lastErrorCode, last_error_at AS lastErrorAt,
  last_success_at AS lastSuccessAt, last_sweep_at AS lastSweepAt`

const entryColumns = `task_id AS taskId, calendar_url AS calendarUrl, href,
  etag, content_hash AS contentHash, failed_hash AS failedHash, failures,
  retry_at AS retryAt, last_error_code AS lastErrorCode`

/** The name of the calendar file for a task; this installation's own. */
export function entryName(installationKey: string, taskId: number) {
  return `postfuchs-${installationKey}-task-${taskId}.ics`
}

export function entryUid(installationKey: string, taskId: number) {
  return `task-${taskId}-${installationKey}@postfuchs`
}

/** The task of a file name of this installation, or undefined. */
export function taskOfEntryName(installationKey: string, href: URL) {
  const name = href.pathname.split('/').at(-1) ?? ''
  const match = /^postfuchs-([0-9a-f]{16})-task-([1-9][0-9]{0,14})\.ics$/u.exec(
    name,
  )
  if (!match || match[1] !== installationKey) return undefined
  return Number(match[2])
}

export function entryHref(
  calendarUrl: string,
  installationKey: string,
  taskId: number,
) {
  const base = new URL(calendarUrl)
  if (!base.pathname.endsWith('/')) base.pathname += '/'
  return new URL(entryName(installationKey, taskId), base)
}

export function createCalendarStore(sqlite: Sqlite) {
  const readSettings = sqlite.prepare<
    [],
    Omit<
      CalendarSettingsRow,
      'enabled' | 'allowHomeNetwork' | 'includePrivate' | 'kinds'
    > & {
      enabled: number
      allowHomeNetwork: number
      includePrivate: number
      kinds: string
    }
  >(`SELECT ${settingsColumns} FROM calendar_settings WHERE id = 1`)

  function settings(): CalendarSettingsRow | undefined {
    const row = readSettings.get()
    if (!row) return undefined
    let kinds: TaskKind[]
    try {
      kinds = kindsSchema.parse(JSON.parse(row.kinds))
    } catch {
      kinds = [...defaultCalendarKinds]
    }
    return {
      ...row,
      enabled: row.enabled === 1,
      allowHomeNetwork: row.allowHomeNetwork === 1,
      includePrivate: row.includePrivate === 1,
      kinds,
    }
  }

  /** The row, made with a new installation key on first use. */
  function ensureSettings(now: Date): CalendarSettingsRow {
    sqlite
      .prepare(
        `INSERT INTO calendar_settings (id, installation_key, updated_at)
         VALUES (1, ?, ?) ON CONFLICT (id) DO NOTHING`,
      )
      .run(randomBytes(8).toString('hex'), now.toISOString())
    return settings()!
  }

  const columnOf: Record<keyof CalendarSettingsRow, string> = {
    installationKey: 'installation_key',
    enabled: 'enabled',
    serverUrl: 'server_url',
    username: 'username',
    passwordEncrypted: 'password_encrypted',
    calendarUrl: 'calendar_url',
    calendarName: 'calendar_name',
    allowHomeNetwork: 'allow_home_network',
    includePrivate: 'include_private',
    kinds: 'kinds',
    reminderTerminDays: 'reminder_termin_days',
    reminderFristDays: 'reminder_frist_days',
    stoppedReason: 'stopped_reason',
    retryAt: 'retry_at',
    retryCount: 'retry_count',
    lastErrorCode: 'last_error_code',
    lastErrorAt: 'last_error_at',
    lastSuccessAt: 'last_success_at',
    lastSweepAt: 'last_sweep_at',
  }

  function updateSettings(
    fields: Partial<CalendarSettingsRow>,
    extra: { updatedAt?: string; updatedByAccountId?: number } = {},
  ) {
    const sets: string[] = []
    const values: (string | number | null)[] = []
    for (const [key, value] of Object.entries(fields) as [
      keyof CalendarSettingsRow,
      unknown,
    ][]) {
      if (key === 'installationKey') continue
      sets.push(`${columnOf[key]} = ?`)
      values.push(
        key === 'kinds'
          ? JSON.stringify(value)
          : typeof value === 'boolean'
            ? Number(value)
            : (value as string | number | null),
      )
    }
    if (extra.updatedAt !== undefined) {
      sets.push('updated_at = ?')
      values.push(extra.updatedAt)
    }
    if (extra.updatedByAccountId !== undefined) {
      sets.push('updated_by_account_id = ?')
      values.push(extra.updatedByAccountId)
    }
    if (sets.length === 0) return
    sqlite
      .prepare(`UPDATE calendar_settings SET ${sets.join(', ')} WHERE id = 1`)
      .run(...values)
  }

  const allEntries = sqlite.prepare<[], CalendarEntryRow>(
    `SELECT ${entryColumns} FROM calendar_entry ORDER BY task_id`,
  )
  const oneEntry = sqlite.prepare<[number], CalendarEntryRow>(
    `SELECT ${entryColumns} FROM calendar_entry WHERE task_id = ?`,
  )

  // Open tasks with a day, of letters not in the trash, that are not old
  // stock waiting to be looked at (tasks/board.ts, state "altbestand").
  const wantedTasks = sqlite.prepare<
    [],
    {
      id: number
      kind: TaskKind
      title: string
      dueOn: string
      dueTime: string | null
      place: string | null
      senderName: string | null
      source: string
    }
  >(
    `SELECT t.id, t.kind, t.title, t.due_on AS dueOn, t.due_time AS dueTime,
       t.place, s.name AS senderName, d.source
     FROM task t
     JOIN ${activeDocument} d ON d.id = t.document_id
     LEFT JOIN "case" c ON c.id = d.case_id
     LEFT JOIN sender s ON s.id = coalesce(d.sender_id, c.sender_id)
     WHERE t.deleted_at IS NULL AND t.status = 'offen' AND t.due_on IS NOT NULL
       AND NOT (t.source = 'ki' AND d.legacy = 1 AND t.user_changed_at IS NULL)
     ORDER BY t.id`,
  )

  const privateOf = sqlite.prepare<[number], { source: string }>(
    `SELECT d.source FROM task t JOIN ${activeDocument} d ON d.id = t.document_id
     WHERE t.id = ? AND t.deleted_at IS NULL`,
  )

  return {
    settings,
    ensureSettings,
    updateSettings,
    entries: () => allEntries.all(),
    entry: (taskId: number) => oneEntry.get(taskId),

    /**
     * Whether the letter of this task is private right now (or the task or
     * letter is gone, which counts the same). Asked again directly before
     * every write, since a letter can become private at any moment.
     */
    isPrivateOrGone(taskId: number) {
      const row = privateOf.get(taskId)
      return row === undefined || row.source === 'privat'
    },

    /** Where the letter of this task comes from now; undefined if gone. */
    sourceOf(taskId: number) {
      return privateOf.get(taskId)?.source
    },

    /** Every task as it should stand in the calendar now. */
    wanted(
      settings: CalendarSettingsRow,
      today: string,
      db: ReturnType<typeof openDatabase>['db'],
    ): Map<number, WantedEntry> {
      const wanted = new Map<number, WantedEntry>()
      if (settings.calendarUrl === '') return wanted
      try {
        new URL(settings.calendarUrl)
      } catch {
        // A stored address that is no address: nothing can go there.
        return wanted
      }
      const language = householdLanguage(db)
      const kinds = new Set(settings.kinds)
      // Open as the task list shows it: a copy of a task standing behind
      // the one listed (tasks/board.ts) is no second entry.
      const open = new Set(
        taskBoard(sqlite, today)
          .filter((task) => task.open)
          .map((task) => task.id),
      )
      for (const task of wantedTasks.all()) {
        if (!kinds.has(task.kind) || !open.has(task.id)) continue
        // Letters from "privat" stay out unless the household said so.
        if (task.source !== 'scan' && !settings.includePrivate) continue
        const uid = entryUid(settings.installationKey, task.id)
        const reminderDays =
          task.kind === 'termin'
            ? settings.reminderTerminDays
            : task.kind === 'frist' || task.kind === 'einreichen'
              ? settings.reminderFristDays
              : undefined
        const file = (now: Date) =>
          taskCalendarFile(
            {
              id: task.id,
              kind: task.kind,
              title: task.title,
              dueOn: task.dueOn,
              dueTime: task.dueTime,
              // A private letter (#151): only kind, title and when it is
              // due go into a calendar, no sender or place.
              place: task.source === 'scan' ? task.place : null,
              senderName: task.source === 'scan' ? task.senderName : null,
              letterDate: null,
            },
            now,
            (day, time) =>
              atLocalTime(day, Number(time.slice(0, 2)), Number(time.slice(3))),
            { uid, pointerOnly: true, reminderDays, language },
          )
        wanted.set(task.id, {
          taskId: task.id,
          uid,
          href: entryHref(
            settings.calendarUrl,
            settings.installationKey,
            task.id,
          ),
          hash: createHash('sha256')
            .update(file(new Date(0)))
            .digest('hex'),
          file,
          source: task.source,
        })
      }
      return wanted
    },

    /** Recorded before the first write, so the entry is never forgotten. */
    remember(taskId: number, calendarUrl: string, href: URL) {
      sqlite
        .prepare(
          `INSERT INTO calendar_entry (task_id, calendar_url, href)
           VALUES (?, ?, ?) ON CONFLICT (task_id) DO NOTHING`,
        )
        .run(taskId, calendarUrl, href.href)
    },

    written(taskId: number, etag: string | null, hash: string) {
      sqlite
        .prepare(
          `UPDATE calendar_entry SET etag = ?, content_hash = ?, failed_hash = NULL,
             failures = 0, retry_at = NULL, last_error_code = NULL
           WHERE task_id = ?`,
        )
        .run(etag, hash, taskId)
    },

    /** The entry is known to hold something else now; checked on next write. */
    unsure(taskId: number) {
      sqlite
        .prepare(
          `UPDATE calendar_entry SET etag = NULL, content_hash = NULL WHERE task_id = ?`,
        )
        .run(taskId)
    },

    refused(
      taskId: number,
      hash: string,
      code: CalendarErrorCode,
      retryAt: string | null,
    ) {
      sqlite
        .prepare(
          `UPDATE calendar_entry SET
             failures = CASE WHEN failed_hash = ? THEN failures + 1 ELSE 1 END,
             failed_hash = ?, retry_at = ?, last_error_code = ?
           WHERE task_id = ?`,
        )
        .run(hash, hash, retryAt, code, taskId)
    },

    forget(taskId: number) {
      sqlite.prepare('DELETE FROM calendar_entry WHERE task_id = ?').run(taskId)
    },

    /** Rows of another calendar than `calendarUrl` (left there on a switch). */
    forgetOtherCalendars(calendarUrl: string) {
      sqlite
        .prepare('DELETE FROM calendar_entry WHERE calendar_url <> ?')
        .run(calendarUrl)
    },

    entriesIn(calendarUrl: string) {
      return (
        sqlite
          .prepare<[string], { count: number }>(
            'SELECT count(*) AS count FROM calendar_entry WHERE calendar_url = ?',
          )
          .get(calendarUrl)?.count ?? 0
      )
    },

    resetEntryFailures() {
      sqlite
        .prepare(
          `UPDATE calendar_entry SET failures = 0, failed_hash = NULL,
             retry_at = NULL, last_error_code = NULL`,
        )
        .run()
    },
  }
}

export type CalendarStore = ReturnType<typeof createCalendarStore>
