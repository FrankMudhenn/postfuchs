// Tasks the analysis detected in a letter (#104), and what a new analysis
// of the same letter does with them.
//
// The rule: a new analysis never changes what the user set. A detected task
// the user ticked off, marked as not needed, changed, opened or deleted
// stays exactly as it is, and the new reading of it does not come back as
// a second task. Only detected tasks the user never touched are read anew:
// changed when the analysis reads them again, removed when it no longer
// does. Tasks the user made are never touched here.
//
// Which new reading is which earlier task, always compared with what the
// analysis read before (read_key: kind and date of the last reading, not
// what the user changed them to; for appointments also the time):
//  1. the same kind, date, title and time;
//  2. the same kind and the closest date; a task the user touched only
//     within two weeks, so a new deadline far from a ticked-off one is
//     never swallowed by it;
//  3. a task the user touched with the same date but another kind (the
//     analysis may read "object to a change" once as frist, once as
//     entscheiden).
// So a deadline the user deleted stays deleted even when the analysis now
// reads its date a little differently. Missing a deadline is worse than one
// task too many: in doubt the reading counts as new.
import { and, asc, eq, isNull } from 'drizzle-orm'
import {
  maxTaskPlaceLength,
  maxTaskTitleLength,
  taskKindLabels,
} from '@postfuchs/shared'
import type { AnalysisTransaction } from '../analysis/cases.js'
import { toCalendarDate } from '../analysis/conversions.js'
import type { ExtractedTask } from '../analysis/extraction-schema.js'
import { tasks } from '../db/schema.js'

/** At most this many tasks are taken from one letter. */
export const maxDetectedTasks = 10

const timePattern = /^([01]?[0-9]|2[0-3])[:.]([0-5][0-9])$/u

function toTime(value: string | null) {
  const match = value === null ? null : timePattern.exec(value.trim())
  return match ? `${match[1]!.padStart(2, '0')}:${match[2]}` : null
}

type Reading = {
  kind: ExtractedTask['kind']
  title: string
  dueOn: string | null
  dueTime: string | null
  place: string | null
  dueUncertain: boolean
  readKey: string
}

/**
 * A task as PostFuchs stores it. A date that is no calendar day is dropped
 * and the task marked uncertain, so it is still listed; a time that is no
 * HH:MM is dropped.
 */
export function toReading(task: ExtractedTask): Reading {
  const dueOn = task.due_date === null ? null : toCalendarDate(task.due_date)
  const title =
    task.title.trim().slice(0, maxTaskTitleLength) || taskKindLabels[task.kind]
  // Time and place belong to appointments only (the form shows them there);
  // a time like "9:30" or "09.30" is written as "09:30".
  const dueTime = task.kind === 'termin' ? toTime(task.due_time) : null
  return {
    kind: task.kind,
    title,
    dueOn,
    dueTime,
    place:
      task.kind === 'termin'
        ? task.place?.trim().slice(0, maxTaskPlaceLength) || null
        : null,
    dueUncertain:
      task.due_date_uncertain || (task.due_date !== null && dueOn === null),
    // Kind, date (with the time of an appointment) and title as read (never
    // as the user changed them).
    // The space is there also without a time: a key without it was written
    // before times were kept (#160).
    readKey: `${task.kind}|${dueOn ?? ''} ${dueTime ?? ''}|${title.toLowerCase()}`,
  }
}

type Existing = typeof tasks.$inferSelect

/**
 * The user set something on it: it stays as it is. Putting a task off
 * (#116) counts like any other change of the user's, also once it came
 * back, so a new reading neither removes it nor moves its date (and with it
 * the day it comes back). Only "Rückgängig" right after putting it off
 * takes that back.
 */
function touched(task: Existing) {
  return (
    task.deletedAt !== null ||
    task.userChangedAt !== null ||
    task.status !== 'offen' ||
    task.deferredAt !== null
  )
}

function dayNumber(day: string | null) {
  return day === null ? null : Date.parse(`${day}T00:00:00Z`) / 86_400_000
}

/** Distance of two dates in days; a missing date is far from any other. */
function distance(first: string | null, second: string | null) {
  const a = dayNumber(first)
  const b = dayNumber(second)
  if (a === null && b === null) return 0
  if (a === null || b === null) return 100_000
  return Math.abs(a - b)
}

/** Days within which a reading still counts as a touched task's. */
export const maxTouchedGap = 14

/**
 * Kind, date, time and title as the analysis read them last (read_key).
 * A key written before #160 has no time: then an appointment's time stands
 * in for it (ticking off keeps it). The user may have changed that time, so
 * for a task the user touched it is a guess (`timeSure` false).
 */
function readOf(task: Existing) {
  const key = task.readKey ?? `${task.kind}|${task.dueOn ?? ''}|`
  const first = key.indexOf('|')
  const second = key.indexOf('|', first + 1)
  const when = key.slice(first + 1, second === -1 ? undefined : second)
  const space = when.indexOf(' ')
  const day = space === -1 ? when : when.slice(0, space)
  const kind = key.slice(0, first)
  const time =
    space !== -1
      ? when.slice(space + 1) || null
      : kind === 'termin'
        ? task.dueTime
        : null
  return {
    kind,
    dueOn: day ? day : null,
    dueTime: time,
    timeSure: space !== -1 || !touched(task),
    title: second === -1 ? '' : key.slice(second + 1),
  }
}

const sameTitle = (task: Existing, reading: Reading) =>
  readOf(task).title === reading.title.toLowerCase()

const sameTime = (task: Existing, reading: Reading) =>
  readOf(task).dueTime === reading.dueTime

/** The reading is exactly what the analysis read for this task last time. */
const readAs = (task: Existing, reading: Reading) =>
  readOf(task).kind === reading.kind &&
  readOf(task).dueOn === reading.dueOn &&
  sameTitle(task, reading) &&
  sameTime(task, reading)

/**
 * Without a date nothing tells two tasks of one kind apart but their title:
 * a task the user touched takes an undated reading only with the same title,
 * so a new undated task is never swallowed by one already ticked off.
 */
function undatedMatch(task: Existing, reading: Reading) {
  if (!touched(task) || reading.dueOn !== null || readOf(task).dueOn !== null)
    return true
  return sameTitle(task, reading)
}

/** Ticked off (done or not needed) and still shown. */
const visiblyCompleted = (task: Existing) =>
  task.status !== 'offen' && task.deletedAt === null

/**
 * Pairs each new reading with at most one earlier detected task of the
 * letter and returns the order in which to apply the readings.
 */
export function pairReadings(readings: Reading[], existing: Existing[]) {
  const pairs = new Map<number, Existing>()
  let free = new Set(existing)
  const order = [...readings.keys()]
  const closest = (
    fits: (task: Existing, reading: Reading, gap: number) => boolean,
    rewordedDeadlines?: number[],
  ) => {
    for (;;) {
      let best:
        | {
            index: number
            task: Existing
            gap: number
            title: boolean
            time: boolean
          }
        | undefined
      for (const index of rewordedDeadlines ?? order) {
        if (pairs.has(index)) continue
        const reading = readings[index]!
        for (const task of free) {
          const previous = readOf(task)
          const gap = distance(previous.dueOn, reading.dueOn)
          if (!fits(task, reading, gap) || !undatedMatch(task, reading))
            continue
          const deadlineTie =
            rewordedDeadlines !== undefined &&
            previous.kind === 'frist' &&
            gap === 0
          if (deadlineTie && visiblyCompleted(task)) continue
          const title = sameTitle(task, reading)
          // A guessed time fits, but loses against a time known for sure.
          // Time says nothing about a reworded deadline, even in older keys.
          const time =
            deadlineTie || (sameTime(task, reading) && previous.timeSure)
          // Closest date first; on equal distance the same title (two
          // deadlines on one day), then the same time (two appointments of
          // one name on one day), then a task the user touched, so it keeps
          // blocking its own reading.
          if (
            !best ||
            gap < best.gap ||
            (gap === best.gap && title && !best.title) ||
            (gap === best.gap && title === best.title && time && !best.time) ||
            (gap === best.gap &&
              title === best.title &&
              time === best.time &&
              touched(task) &&
              !touched(best.task))
          )
            best = { index, task, gap, title, time }
        }
      }
      if (!best) return
      pairs.set(best.index, best.task)
      free.delete(best.task)
    }
  }
  const matchRemaining = (rewordedDeadlines?: number[]) => {
    // 2. Same kind, closest date; one pass for both, so a closer untouched
    // task never loses its reading to a touched one further away.
    closest(
      (task, reading, gap) =>
        readOf(task).kind === reading.kind &&
        (!touched(task) || gap <= maxTouchedGap),
      rewordedDeadlines,
    )
    // 3. A touched task: the same date read as another kind, or the same
    // title and kind with the date missing on one side.
    closest(
      (task, reading, gap) =>
        touched(task) &&
        ((reading.dueOn !== null && gap === 0) ||
          (readOf(task).kind === reading.kind &&
            sameTitle(task, reading) &&
            (reading.dueOn === null || readOf(task).dueOn === null))),
      rewordedDeadlines,
    )
  }
  // 1. Exactly as read before: kind, date, title and time.
  closest(
    (task, reading, gap) =>
      readOf(task).kind === reading.kind &&
      gap === 0 &&
      sameTitle(task, reading) &&
      sameTime(task, reading),
  )
  // Group unmatched deadlines by their concrete reading date.
  const days = new Map<
    string,
    { indexes: number[]; untouched: boolean; competing: boolean }
  >()
  readings.forEach((reading, index) => {
    if (pairs.has(index) || reading.kind !== 'frist' || reading.dueOn === null)
      return
    const day = days.get(reading.dueOn)
    if (day) day.indexes.push(index)
    else
      days.set(reading.dueOn, {
        indexes: [index],
        untouched: false,
        competing: false,
      })
  })
  for (const task of free) {
    const previous = readOf(task)
    if (previous.kind !== 'frist' || previous.dueOn === null) continue
    const day = days.get(previous.dueOn)
    if (!day) continue
    if (!touched(task)) day.untouched = true
    else if (
      visiblyCompleted(task) ||
      (task.deletedAt !== null && !previous.timeSure)
    )
      day.competing = true
  }
  const rewordedDeadlines = [...days.values()].flatMap(
    ({ indexes, untouched, competing }) =>
      untouched && competing ? indexes : [],
  )
  matchRemaining()
  if (rewordedDeadlines.length === 0) return { pairs, order }

  // Keep the usual outcome for every other reading, including those with no
  // partner. Reconsider only the deadline readings in the same-day ties.
  for (const index of rewordedDeadlines) pairs.delete(index)
  const assigned = new Set(pairs.values())
  free = new Set(existing.filter((task) => !assigned.has(task)))
  rewordedDeadlines.sort((a, b) => {
    const first = readings[a]!.readKey
    const second = readings[b]!.readKey
    return first === second ? 0 : first < second ? -1 : 1
  })
  matchRemaining(rewordedDeadlines)

  // Give new deadlines in these ties stable IDs without moving any other
  // reading out of its original slot.
  const newDeadlines = rewordedDeadlines.filter((index) => !pairs.has(index))
  const slots = [...newDeadlines].sort((a, b) => a - b)
  slots.forEach((slot, index) => {
    order[slot] = newDeadlines[index]!
  })
  return { pairs, order }
}

type Own = {
  kind: string
  dueOn: string | null
  dueTime: string | null
  title: string
}

/**
 * The readings that are a task the user noted by hand: each of the user's
 * tasks stands for at most one reading, so it never hides a second task of
 * the same kind on its day. It may be that reading when kind and date are
 * the same and two times, if both are known, are the same; without a date
 * only the same title says so. Among those, the same title and time come
 * first; when several fit equally well, it hides none. Returns the indexes
 * of the readings.
 */
function notedByUser(readings: Reading[], own: Own[], known: Existing[]) {
  const noted = new Set<number>()
  // A task with a time first: it fits fewer readings.
  const left = new Set(
    [...own].sort(
      (a, b) => Number(b.dueTime !== null) - Number(a.dueTime !== null),
    ),
  )
  // A reading exactly as an earlier detected task was read belongs to that
  // task; a task of the user's hides it only with the same title and time,
  // so the order of the answer never decides.
  const earlier = (reading: Reading) =>
    known.some((task) => readAs(task, reading))
  const fits = (mine: Own, reading: Reading) =>
    mine.kind === reading.kind &&
    mine.dueOn === reading.dueOn &&
    (mine.dueTime === null ||
      reading.dueTime === null ||
      mine.dueTime === reading.dueTime) &&
    (reading.dueOn !== null ||
      mine.title.trim().toLowerCase() === reading.title.toLowerCase())
  const title = (mine: Own, reading: Reading) =>
    mine.title.trim().toLowerCase() === reading.title.toLowerCase()
  // Two known times that are the same; two missing ones say nothing.
  const time = (mine: Own, reading: Reading) =>
    mine.dueTime !== null && mine.dueTime === reading.dueTime
  const passes = [
    (mine: Own, reading: Reading) =>
      title(mine, reading) && mine.dueTime === reading.dueTime,
    title,
    time,
    () => true,
  ]
  const last = passes[passes.length - 1]
  for (const pass of passes)
    for (const mine of left) {
      const candidates = [...readings.entries()].filter(
        ([index, reading]) =>
          !noted.has(index) && fits(mine, reading) && pass(mine, reading),
      )
      const free = candidates.filter(
        ([, reading]) => pass === passes[0] || !earlier(reading),
      )
      if (free.length === 1) {
        noted.add(free[0]![0])
        left.delete(mine)
      }
      // Several fit as well: nothing says which one it is, so it hides none
      // (one task too many rather than one lost).
      else if (free.length > 1) left.delete(mine)
      // Its best reading belongs to an earlier detected task: the user's
      // task is that one (noted twice), and it hides no other reading.
      else if (candidates.length > 0 && pass !== last) left.delete(mine)
    }
  return noted
}

/**
 * Applies the tasks of an analysis to its letter. Call inside the
 * transaction that applies the rest of the result. An extraction without a
 * list of tasks (stored before #104) leaves the tasks as they are.
 */
export function applyDetectedTasks(
  tx: AnalysisTransaction,
  documentId: number,
  detected: ExtractedTask[] | undefined,
  now: Date,
) {
  if (detected === undefined) return
  // The same task twice in one answer counts once; two appointments of the
  // same name on one day at other times or places are two.
  const unique: Reading[] = []
  for (const reading of detected.map(toReading))
    if (
      !unique.some(
        (other) =>
          other.readKey === reading.readKey &&
          other.dueTime === reading.dueTime &&
          other.place === reading.place,
      )
    )
      unique.push(reading)
  const existing = tx
    .select()
    .from(tasks)
    .where(and(eq(tasks.documentId, documentId), eq(tasks.source, 'ki')))
    .orderBy(asc(tasks.id))
    .all()
  // The user may have noted a task by hand before the analysis read it: that
  // reading is left out before pairing, so it never takes another task's
  // partner, and an untouched earlier reading of it goes.
  const noted = notedByUser(
    unique,
    tx
      .select({
        kind: tasks.kind,
        dueOn: tasks.dueOn,
        dueTime: tasks.dueTime,
        title: tasks.title,
      })
      .from(tasks)
      .where(
        and(
          eq(tasks.documentId, documentId),
          eq(tasks.source, 'nutzer'),
          isNull(tasks.deletedAt),
        ),
      )
      .all(),
    existing,
  )
  const readings = unique
    .filter((_, index) => !noted.has(index))
    .slice(0, maxDetectedTasks)
  // An earlier detected task read exactly like a reading the user noted
  // stays out of pairing: it is that reading's, so it never takes another
  // one (a deleted task would hide it). Untouched, it goes below.
  const reserved = new Set<Existing>()
  for (const index of noted) {
    const reading = unique[index]!
    const task = existing.find(
      (candidate) => !reserved.has(candidate) && readAs(candidate, reading),
    )
    if (task) reserved.add(task)
  }
  const { pairs, order } = pairReadings(
    readings,
    existing.filter((task) => !reserved.has(task)),
  )
  const paired = new Set(pairs.values())
  for (const task of existing)
    if (!paired.has(task) && !touched(task))
      tx.delete(tasks).where(eq(tasks.id, task.id)).run()
  for (const index of order) {
    const reading = readings[index]!
    const task = pairs.get(index)
    const fields = {
      kind: reading.kind,
      title: reading.title,
      dueOn: reading.dueOn,
      dueTime: reading.dueTime,
      place: reading.place,
      dueUncertain: reading.dueUncertain,
      readKey: reading.readKey,
    }
    if (!task)
      tx.insert(tasks)
        .values({
          ...fields,
          documentId,
          source: 'ki',
          createdAt: now.toISOString(),
        })
        .run()
    else if (!touched(task))
      tx.update(tasks).set(fields).where(eq(tasks.id, task.id)).run()
    // A touched task keeps everything the user set; only what the analysis
    // read last is noted, so the next reading is compared with it.
    else
      tx.update(tasks)
        .set({ readKey: reading.readKey })
        .where(eq(tasks.id, task.id))
        .run()
  }
}
