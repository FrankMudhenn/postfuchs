import { buildHeader } from '@postfuchs/shared'
import type { QueryClient } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'
import { updateServiceWorker } from './service-worker'

/**
 * Switching to a new version after an update (#102). The server names the
 * build of its web app in every answer (apps/server/src/build-id.ts). If it
 * differs from the build of this page, the page is older than the server: it
 * updates the service worker and reloads, unless that would throw away input
 * or a running upload. Then, and if the reload did not bring the new version,
 * it shows a notice with a button instead.
 */
export { buildHeader }

/**
 * 'available': the server has a newer version, the page asks to reload.
 * 'outdated': an answer did not fit what this page expects; it cannot go on
 * reliably until it is reloaded.
 */
export type UpdateNotice = 'none' | 'available' | 'outdated'

/** Survives the reload, so a reload that brought no new version is not repeated. */
const reloadedForKey = 'postfuchs-reloaded-for-build'

type Options = {
  ownBuild: string
  reload: () => void
  updateServiceWorker: (
    previous?: ServiceWorker | null,
  ) => Promise<false | void>
  storage: () => Storage | undefined
  now?: () => number
}

/**
 * A field outside a form counts this long after its last change even when
 * empty: a cleared search term reaches the address only after a short pause
 * (300 ms on the filing page), and a reload before that would bring it back.
 */
const recentInputMs = 1000

export function createUpdateWatch({
  ownBuild,
  reload,
  updateServiceWorker,
  storage,
  now = () => Date.now(),
}: Options) {
  let notice: UpdateNotice = 'none'
  let client: QueryClient | undefined
  let handledBuild: string | undefined
  // Every build this page has switched to. Answers may arrive out of order
  // during two updates in quick succession: a late answer naming an earlier
  // build must not count as new again (#155).
  const seenBuilds = new Set<string>()
  let waitingForControl: string | undefined
  let observedController: ServiceWorker | null | undefined
  // The newer build the server named last, for the reload button (#151).
  let newerBuild: string | undefined
  // Work a page started that shows neither as a mutation nor as a field yet,
  // e.g. dropped photos being checked before their dialog opens.
  let holds = 0
  const listeners = new Set<() => void>()
  // Fields outside a form the user typed into or chose a file for (search,
  // filters). A field that is no longer on the page holds nothing to lose.
  const touchedFields = new WeakMap<Element, number>()
  // Forms the user typed into or used a button of (e.g. "Passwort erzeugen",
  // which fills a field without an input event): 'changed' until they submit
  // it, then 'submitted', which counts only while a field still holds
  // something (a failed submit keeps the input, a successful one clears it).
  const touchedForms = new WeakMap<HTMLFormElement, 'changed' | 'submitted'>()

  function show(next: Exclude<UpdateNotice, 'none'>) {
    if (notice === 'outdated') return
    notice = next
    for (const listener of listeners) listener()
  }

  /**
   * Whether a reload would throw away what the user is doing: a field they
   * typed into that still holds something, or an open dialog (photos sorted
   * by buttons, a half-filled payment) whose state no field shows.
   */
  function hasInput() {
    let edited = false
    for (const field of document.querySelectorAll(
      'input, select, textarea, [contenteditable]',
    )) {
      const changedAt = touchedFields.get(field)
      if (changedAt === undefined) continue
      if (now() - changedAt < recentInputMs || holdsInput(field)) edited = true
      else touchedFields.delete(field)
    }
    for (const form of document.forms) {
      const state = touchedForms.get(form)
      if (state === 'submitted' && !formHoldsInput(form))
        touchedForms.delete(form)
      else if (state) edited = true
    }
    return (
      holds > 0 ||
      edited ||
      document.querySelector('[role="dialog"], [role="alertdialog"]') !== null
    )
  }

  /**
   * The reload this page made by itself: from which build to which. Stored as
   * "from>to"; builds never contain ">" (apps/server/src/build-id.ts).
   */
  function lastReload() {
    try {
      const [from, to] = (storage()?.getItem(reloadedForKey) ?? '').split('>')
      return from && to ? { from, to } : undefined
    } catch {
      return undefined
    }
  }

  /** The build this very page already reloaded for, if it did. */
  function reloadedFor() {
    const reload = lastReload()
    return reload?.from === ownBuild ? reload.to : undefined
  }

  function rememberReload(build: string) {
    try {
      const store = storage()
      if (!store) return false
      store.setItem(reloadedForKey, `${ownBuild}>${build}`)
      return true
    } catch {
      // Without storage a reload could repeat itself; ask instead.
      return false
    }
  }

  function forgetReload() {
    try {
      storage()?.removeItem(reloadedForKey)
    } catch {
      // Nothing to forget without storage.
    }
  }

  function reloadWhenSafe(build: string) {
    // Checked after the wait: the user may have started typing meanwhile.
    const busy = (client?.isMutating() ?? 0) > 0 || hasInput()
    if (busy || reloadedFor() === build || !rememberReload(build)) {
      show('available')
      return
    }
    reload()
  }

  async function switchTo(build: string) {
    waitingForControl = undefined
    const previous = observedController
    observedController = navigator.serviceWorker?.controller
    const ready = await updateServiceWorker(previous)
    if (build !== handledBuild) return
    if (ready === false) {
      waitingForControl = build
      show('available')
      return
    }
    reloadWhenSafe(build)
  }

  return {
    /** Starts watching the user's input; returns the function that stops it. */
    start(queryClient: QueryClient) {
      client = queryClient
      // A reload that brought another page (the new version or an even newer
      // one) is done: a later update may name that build again (after a
      // rollback), and the page must reload by itself again.
      const reload = lastReload()
      if (ownBuild && reload && reload.from !== ownBuild) forgetReload()
      const onInput = (event: Event) => {
        if (!(event.target instanceof Element)) return
        const form = event.target.closest('form')
        if (form) touchedForms.set(form, 'changed')
        else touchedFields.set(event.target, now())
      }
      const onClick = (event: Event) => {
        if (!(event.target instanceof Element)) return
        const button = event.target.closest('button')
        const form = button?.closest('form')
        if (form && button?.type !== 'submit') touchedForms.set(form, 'changed')
      }
      const onSubmit = (event: Event) => {
        if (event.target instanceof HTMLFormElement)
          touchedForms.set(event.target, 'submitted')
      }
      const workers = navigator.serviceWorker
      observedController = workers?.controller
      const onControllerChange = () => {
        if (!waitingForControl || !workers?.controller) return
        const build = waitingForControl
        waitingForControl = undefined
        reloadWhenSafe(build)
      }
      workers?.addEventListener('controllerchange', onControllerChange)
      document.addEventListener('input', onInput, true)
      document.addEventListener('click', onClick, true)
      document.addEventListener('submit', onSubmit, true)
      return () => {
        workers?.removeEventListener('controllerchange', onControllerChange)
        document.removeEventListener('input', onInput, true)
        document.removeEventListener('click', onClick, true)
        document.removeEventListener('submit', onSubmit, true)
        client = undefined
      }
    },

    /** Called with the build header of every answer from the server. */
    noteServerBuild(build: string | null) {
      if (!ownBuild || !build || build === ownBuild || seenBuilds.has(build))
        return
      seenBuilds.add(build)
      handledBuild = build
      newerBuild = build
      void switchTo(build)
    },

    /**
     * An answer did not fit the expected schema; `build` is the one that very
     * answer named. Only a server that named another build than this page's
     * was updated; then a reload helps, and this shows the notice and returns
     * true. Otherwise (same build, or none named, as in development) the
     * error is a fault that a reload would not fix.
     */
    reportOutdatedResponse(build: string | undefined) {
      if (!ownBuild || !build || build === ownBuild) return false
      // A late answer of a build this page already left behind must not
      // become the target of the reload button (#155).
      if (!seenBuilds.has(build)) newerBuild = build
      show('outdated')
      return true
    },

    /** Keeps the page from reloading by itself until `work` has settled. */
    holdWhile<T>(work: Promise<T>) {
      holds += 1
      // Released a little later: what the work leads to (a dialog) renders
      // only after it has settled.
      const release = () => setTimeout(() => (holds -= 1), 200)
      work.then(release, release)
      return work
    },

    /** For the button of the notice: the user decided, so always reload. */
    async reloadNow() {
      await updateServiceWorker()
      // Remembered like a reload of its own: if the reload does not bring
      // the newer version, the page asks again instead of reloading by
      // itself once more (#151). Without storage the button still reloads.
      if (newerBuild) rememberReload(newerBuild)
      reload()
    },

    current: () => notice,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

/** Whether a field the user changed still holds something to lose. */
function holdsInput(field: Element) {
  if (field instanceof HTMLInputElement) {
    if (field.type === 'checkbox' || field.type === 'radio') return true
    if (field.type === 'file') return (field.files?.length ?? 0) > 0
    return field.value !== ''
  }
  if (field instanceof HTMLTextAreaElement) return field.value !== ''
  // Selects and editable areas: no way to tell an empty state apart.
  return true
}

/** Whether a submitted form still holds something a reload would lose. */
function formHoldsInput(form: HTMLFormElement) {
  return [...form.elements].some(
    (field) =>
      (field instanceof HTMLInputElement &&
        !['button', 'submit', 'reset', 'hidden'].includes(field.type) &&
        holdsInput(field)) ||
      (field instanceof HTMLTextAreaElement && holdsInput(field)),
  )
}

export const updateWatch = createUpdateWatch({
  ownBuild: __POSTFUCHS_BUILD__,
  reload: () => window.location.reload(),
  updateServiceWorker: (previous) => updateServiceWorker(undefined, previous),
  storage: () => window.sessionStorage,
})

export function useUpdateNotice() {
  return useSyncExternalStore(updateWatch.subscribe, updateWatch.current)
}
