import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { updateServiceWorker } from '@/lib/service-worker'

// Issue #102: before reloading for a new version, the new service worker must
// have taken over, or the reload shows the old start page again.

class FakeWorker extends EventTarget {
  state: ServiceWorkerState = 'installing'
  become(state: ServiceWorkerState) {
    this.state = state
    this.dispatchEvent(new Event('statechange'))
  }
}

function fakeRegistration({
  found,
  update = async () => {},
}: {
  found?: FakeWorker
  update?: () => Promise<void>
}) {
  const registration = {
    installing: null as FakeWorker | null,
    waiting: null,
    update: vi.fn(async () => {
      await update()
      registration.installing = found ?? null
    }),
  }
  return registration
}

function installServiceWorker(registration: unknown) {
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { getRegistration: vi.fn(async () => registration) },
  })
}

/** Lets the update run as far as it can without the worker changing. */
async function flush() {
  for (let step = 0; step < 10; step += 1) await Promise.resolve()
}

function track(promise: Promise<unknown>) {
  const state = { done: false }
  void promise.then(() => {
    state.done = true
  })
  return state
}

beforeEach(() => {
  vi.stubEnv('PROD', true)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.useRealTimers()
  Reflect.deleteProperty(navigator, 'serviceWorker')
})

it('wartet, bis der neu gefundene Service Worker aktiv ist', async () => {
  const worker = new FakeWorker()
  const registration = fakeRegistration({ found: worker })
  installServiceWorker(registration)
  const update = track(updateServiceWorker())
  await flush()
  expect(registration.update).toHaveBeenCalledTimes(1)
  expect(update.done).toBe(false)
  worker.become('installed')
  await flush()
  expect(update.done).toBe(false)
  worker.become('activated')
  await flush()
  expect(update.done).toBe(true)
})

it('wartet nicht weiter, wenn der neue Service Worker verworfen wird', async () => {
  const worker = new FakeWorker()
  installServiceWorker(fakeRegistration({ found: worker }))
  const update = track(updateServiceWorker())
  await flush()
  worker.become('redundant')
  await flush()
  expect(update.done).toBe(true)
})

it('wartet höchstens zehn Sekunden auf den neuen Service Worker', async () => {
  vi.useFakeTimers()
  installServiceWorker(fakeRegistration({ found: new FakeWorker() }))
  const update = track(updateServiceWorker())
  await vi.advanceTimersByTimeAsync(9_999)
  expect(update.done).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  expect(update.done).toBe(true)
})

it('kehrt sofort zurück, wenn es keinen neuen Service Worker gibt', async () => {
  const registration = fakeRegistration({})
  installServiceWorker(registration)
  const update = track(updateServiceWorker())
  await flush()
  expect(registration.update).toHaveBeenCalledTimes(1)
  expect(update.done).toBe(true)
})

it('scheitert nicht, wenn die Prüfung offline fehlschlägt', async () => {
  installServiceWorker(
    fakeRegistration({
      update: async () => {
        throw new TypeError('Failed to fetch')
      },
    }),
  )
  await expect(updateServiceWorker()).resolves.toBeUndefined()
})
