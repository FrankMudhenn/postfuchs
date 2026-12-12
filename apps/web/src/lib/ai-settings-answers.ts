import type { AiSettings } from '@postfuchs/shared'
import type { QueryClient } from '@tanstack/react-query'

/** The AI settings as the page shows them: always the newest known state. */
export const aiSettingsKey = ['ai-settings'] as const

/**
 * Every request for the AI settings, read or write, draws a number when it
 * starts, and every answer one when it arrives, from the same counter. So
 * the numbers tell which read started after "unklar" began.
 */
const counters = new WeakMap<QueryClient, number>()
const accepted = new WeakMap<QueryClient, AiSettings>()

function next(client: QueryClient) {
  const value = (counters.get(client) ?? 0) + 1
  counters.set(client, value)
  return value
}

/** Call right before a request for the AI settings goes out. */
export function startSettingsRequest(client: QueryClient): number {
  return next(client)
}

type Served = AiSettings['served']

/**
 * Whether an answer is newer than the shown one (#297). Within one run of
 * the server its counter orders every state it handed out: settings, keys,
 * hold and `retrying` alike. An answer from another run (a restart, also
 * after a restored backup) cannot be ordered: the one arriving later is
 * shown, and the state is unclear until a later read (see acceptSettings).
 */
export function isNewerAnswer(answer: Served, current: Served) {
  if (answer.boot !== current.boot) return true
  return answer.seq > current.seq
}

/**
 * "Unklar" (#297): set by the first failed read, ended only by a read that
 * started after it. A write answer or an earlier read may still show newer
 * data, but they do not tell whether an unanswered write went through.
 */
const unclear = new WeakMap<
  QueryClient,
  { since: number | null; listeners: Set<() => void> }
>()

function unclearOf(client: QueryClient) {
  let entry = unclear.get(client)
  if (!entry) {
    entry = { since: null, listeners: new Set() }
    unclear.set(client, entry)
  }
  return entry
}

function setUnclear(client: QueryClient, since: number | null) {
  const entry = unclearOf(client)
  if (entry.since === since) return
  entry.since = since
  for (const listener of entry.listeners) listener()
}

/** A read failed: the state is unclear until a later read works. */
export function readFailed(client: QueryClient) {
  if (unclearOf(client).since === null) setUnclear(client, next(client))
}

export function isUnclear(client: QueryClient) {
  return unclearOf(client).since !== null
}

export function subscribeUnclear(client: QueryClient, listener: () => void) {
  const { listeners } = unclearOf(client)
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * The one place where an answer about the AI settings (read or write) is
 * taken over. Returns the answer now shown: the given one, or the newer one
 * that was already there.
 */
export function acceptSettings(
  client: QueryClient,
  data: AiSettings,
  started: number,
  /** A read: it may end "unklar" (a write answer never does). */
  read = false,
): { accepted: boolean; settings: AiSettings } {
  const current = client.getQueryData<AiSettings>(aiSettingsKey)
  // Another run of the server: nothing tells which answer is newer, so the
  // state is unclear until a read started from now on, also when it was
  // unclear before. This answer itself never confirms it.
  const otherRun =
    current !== undefined && current.served.boot !== data.served.boot
  if (otherRun) setUnclear(client, next(client))
  const since = unclearOf(client).since
  if (read && since !== null && started > since) setUnclear(client, null)
  const taken = !current || isNewerAnswer(data.served, current.served)
  if (taken) {
    accepted.set(client, data)
    client.setQueryData(aiSettingsKey, data)
  }
  // Only a later read ends "unklar": after a write answer, a refusal or an
  // answer from another run, read now. A read that is still running is
  // finished first, so it is not cancelled by the one it asks for.
  if (isUnclear(client) && (!read || otherRun)) {
    const readNow = () =>
      void client.invalidateQueries({ queryKey: aiSettingsKey, exact: true })
    if (read) setTimeout(readNow, 0)
    else readNow()
  }
  return taken
    ? { accepted: true, settings: data }
    : { accepted: false, settings: current }
}

/**
 * What the query cache stores for the AI settings: always the answer last
 * taken over. A read stores its result only a moment after it was taken
 * over; a write answer taken over in between stays (#297).
 */
export function storedSettings(client: QueryClient) {
  return (_previous: unknown, next: unknown): unknown =>
    accepted.get(client) ?? next
}
