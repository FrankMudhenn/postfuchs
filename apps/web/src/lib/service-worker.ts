import i18n from 'i18next'

/**
 * Registers the service worker that vite-plugin-pwa builds (/sw.js). The
 * plugin's own registration script is switched off in vite.config.ts because
 * it leaves the registration's failure unhandled.
 *
 * Firefox rejects the registration with an InvalidStateError when the page is
 * left before the registration finishes (reload, sign-in, sign-out, any quick
 * navigation). Nothing is lost then: the next page registers again. Unhandled,
 * the rejection showed up as a browser error (issue #44). Every other failure
 * stays visible as an error, because then the app cannot be installed.
 */
export function registerServiceWorker() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'InvalidStateError')
          return
        console.error(i18n.t('common:updateNotice.workerFailed'), error)
      })
  })
}

/**
 * Before reloading (#102), wait at most `limitMs` for a different service
 * worker to take over. Return false if reloading now could still use the
 * old start page. With no worker, reloading can go straight to the server.
 */
export async function updateServiceWorker(
  limitMs = 10_000,
  observedController?: ServiceWorker | null,
): Promise<false | void> {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
  const container = navigator.serviceWorker
  const cancel = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const limit = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), limitMs)
  })
  try {
    return await Promise.race([
      limit,
      activateUpdate(container, cancel.signal, observedController),
    ])
  } catch {
    return container.controller ? false : undefined
  } finally {
    clearTimeout(timer)
    cancel.abort()
  }
}

async function activateUpdate(
  container: ServiceWorkerContainer,
  signal: AbortSignal,
  observedController: ServiceWorker | null | undefined,
) {
  const controller = container.controller
  const registration = await container.getRegistration('/')
  if (signal.aborted) return false
  if (!registration) return controller ? false : undefined
  const previous = controller ?? registration.active
  try {
    await registration.update()
  } catch {
    return previous ? false : undefined
  }
  if (signal.aborted) return false
  const tookOver = () =>
    container.controller && container.controller !== previous
  if (tookOver()) return
  const worker =
    registration.installing ??
    registration.waiting ??
    (registration.active !== previous ? registration.active : null)
  if (!worker) {
    // Another tab can activate the update before this page gets the header.
    if (
      controller &&
      observedController !== undefined &&
      controller !== observedController
    )
      return
    return previous ? false : undefined
  }
  return new Promise<false | void>((resolve) => {
    function finish(result?: false) {
      if (previous) container.removeEventListener('controllerchange', check)
      worker?.removeEventListener('statechange', check)
      signal.removeEventListener('abort', check)
      resolve(result)
    }
    function check() {
      if (tookOver() || (!previous && worker?.state === 'activated')) finish()
      else if (signal.aborted || worker?.state === 'redundant') finish(false)
    }
    if (previous) container.addEventListener('controllerchange', check)
    worker.addEventListener('statechange', check)
    signal.addEventListener('abort', check)
    check()
  })
}
