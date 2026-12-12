import { QueryClient } from '@tanstack/react-query'
import { accountListSchema, sessionResponseSchema } from '@postfuchs/shared'
import { afterEach, expect, it, vi } from 'vitest'
import { createUpdateWatch } from '@/lib/app-update'

// Issue #102: an open page that is older than the server.

afterEach(() => {
  document.body.replaceChildren()
  window.sessionStorage.clear()
})

/** parseResponse reports to the module's own watch; each test gets a fresh one. */
async function freshApi() {
  vi.resetModules()
  const api = await import('@/lib/api')
  const { updateWatch } = await import('@/lib/app-update')
  return { ...api, updateWatch }
}

function setup({
  ownBuild = 'alt-1',
  storage = () => window.sessionStorage as Storage | undefined,
  now = () => Date.now(),
} = {}) {
  const reload = vi.fn()
  let finishUpdate = () => {}
  const updateServiceWorker = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        finishUpdate = resolve
      }),
  )
  const watch = createUpdateWatch({
    ownBuild,
    reload,
    updateServiceWorker,
    storage,
    now,
  })
  const client = new QueryClient()
  const stop = watch.start(client)
  return {
    watch,
    client,
    reload,
    updateServiceWorker,
    stop,
    /** Lets the service worker update finish and the watch decide. */
    async settle() {
      finishUpdate()
      await vi.waitFor(() => expect(updateServiceWorker).toHaveBeenCalled())
      await new Promise((resolve) => setTimeout(resolve, 0))
    },
  }
}

function typeInto() {
  const field = document.createElement('input')
  document.body.append(field)
  field.value = 'Halbfertige Notiz'
  field.dispatchEvent(new Event('input', { bubbles: true }))
  return field
}

it('lädt nicht neu, solange der Server dieselbe oder keine Bauversion nennt', async () => {
  const { watch, reload, updateServiceWorker } = setup()
  watch.noteServerBuild('alt-1')
  watch.noteServerBuild(null)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(updateServiceWorker).not.toHaveBeenCalled()
  expect(reload).not.toHaveBeenCalled()
  expect(watch.current()).toBe('none')
})

it('aktualisiert bei einer neuen Bauversion den Service Worker und lädt genau einmal neu', async () => {
  const { watch, reload, updateServiceWorker, settle } = setup()
  watch.noteServerBuild('neu-2')
  watch.noteServerBuild('neu-2')
  expect(reload).not.toHaveBeenCalled()
  await settle()
  expect(updateServiceWorker).toHaveBeenCalledTimes(1)
  expect(reload).toHaveBeenCalledTimes(1)
  expect(watch.current()).toBe('none')
})

it('lädt nicht neu, wenn etwas eingegeben ist, sondern zeigt den Hinweis', async () => {
  const { watch, reload, settle } = setup()
  const field = typeInto()
  watch.noteServerBuild('neu-2')
  await settle()
  expect(reload).not.toHaveBeenCalled()
  expect(watch.current()).toBe('available')
  expect(field.value).toBe('Halbfertige Notiz')
})

it('prüft die Eingabe erst nach dem Aktualisieren des Service Workers', async () => {
  const { watch, reload, settle } = setup()
  watch.noteServerBuild('neu-2')
  typeInto()
  await settle()
  expect(reload).not.toHaveBeenCalled()
  expect(watch.current()).toBe('available')
})

it('zählt Eingaben in Feldern nicht mehr, die von der Seite verschwunden sind', async () => {
  const { watch, reload, settle } = setup()
  typeInto().remove()
  watch.noteServerBuild('neu-2')
  await settle()
  expect(reload).toHaveBeenCalledTimes(1)
})

it('lädt nicht neu, während ein Hochladen oder Speichern läuft', async () => {
  const { watch, client, reload, settle } = setup()
  const running = client
    .getMutationCache()
    .build(client, { mutationFn: () => new Promise(() => {}) })
  void running.execute(undefined)
  watch.noteServerBuild('neu-2')
  await settle()
  expect(reload).not.toHaveBeenCalled()
  expect(watch.current()).toBe('available')
})

/** The page alt-1 reloads for neu-2; the next page is `next`. */
async function afterReloadFor(next: string) {
  const before = setup()
  before.watch.noteServerBuild('neu-2')
  await before.settle()
  expect(before.reload).toHaveBeenCalledTimes(1)
  before.stop()
  return setup({ ownBuild: next })
}

it('wiederholt das Neuladen nicht, wenn es die neue Version nicht gebracht hat', async () => {
  const { watch, reload, settle } = await afterReloadFor('alt-1')
  watch.noteServerBuild('neu-2')
  await settle()
  expect(reload).not.toHaveBeenCalled()
  expect(watch.current()).toBe('available')
})

it('lädt für eine noch neuere Version wieder von selbst neu', async () => {
  const { watch, reload, settle } = await afterReloadFor('alt-1')
  watch.noteServerBuild('neu-3')
  await settle()
  expect(reload).toHaveBeenCalledTimes(1)
})

it('fragt nach, statt neu zu laden, wenn sich der Browser das Neuladen nicht merken kann', async () => {
  const { watch, reload, settle } = setup({
    storage: () => {
      throw new DOMException('Zugriff verweigert', 'SecurityError')
    },
  })
  watch.noteServerBuild('neu-2')
  await settle()
  expect(reload).not.toHaveBeenCalled()
  expect(watch.current()).toBe('available')
})

it('fragt nach, statt neu zu laden, wenn es keinen Speicher gibt', async () => {
  const { watch, reload, settle } = setup({ storage: () => undefined })
  watch.noteServerBuild('neu-2')
  await settle()
  expect(reload).not.toHaveBeenCalled()
  expect(watch.current()).toBe('available')
})

it('lässt den Hinweis auf eine unpassende Antwort stehen', async () => {
  const { watch, settle } = setup()
  typeInto()
  watch.noteServerBuild('neu-2')
  watch.reportOutdatedResponse('neu-2')
  await settle()
  expect(watch.current()).toBe('outdated')
})

it('der Knopf lädt auch mit Eingaben neu, nach dem Aktualisieren des Service Workers', async () => {
  const { watch, reload, updateServiceWorker, settle } = setup()
  typeInto()
  const done = watch.reloadNow()
  expect(reload).not.toHaveBeenCalled()
  await settle()
  await done
  expect(updateServiceWorker).toHaveBeenCalledTimes(1)
  expect(reload).toHaveBeenCalledTimes(1)
})

it('lädt nach dem Knopf nicht noch einmal von selbst neu, wenn die neue Version nicht kam (#151)', async () => {
  const before = setup()
  typeInto()
  before.watch.noteServerBuild('neu-2')
  await before.settle()
  expect(before.watch.current()).toBe('available')
  const done = before.watch.reloadNow()
  await before.settle()
  await done
  expect(before.reload).toHaveBeenCalledTimes(1)
  before.stop()
  document.body.replaceChildren()

  // The reload brought the same page; the server still names neu-2.
  const { watch, reload, settle } = setup({ ownBuild: 'alt-1' })
  watch.noteServerBuild('neu-2')
  await settle()
  expect(reload).not.toHaveBeenCalled()
  expect(watch.current()).toBe('available')
})

it('lädt nach dem Knopf bei einer unpassenden Antwort nicht noch einmal von selbst neu (#151)', async () => {
  const before = setup()
  before.watch.reportOutdatedResponse('neu-2')
  const done = before.watch.reloadNow()
  await before.settle()
  await done
  expect(before.reload).toHaveBeenCalledTimes(1)
  before.stop()

  const { watch, reload, settle } = setup({ ownBuild: 'alt-1' })
  watch.noteServerBuild('neu-2')
  await settle()
  expect(reload).not.toHaveBeenCalled()
  expect(watch.current()).toBe('available')
})

it('lädt nicht neu, solange ein Dialog offen ist', async () => {
  const { watch, reload, settle } = setup()
  const dialog = document.createElement('div')
  dialog.setAttribute('role', 'dialog')
  document.body.append(dialog)
  watch.noteServerBuild('neu-2')
  await settle()
  expect(reload).not.toHaveBeenCalled()
  expect(watch.current()).toBe('available')
})

it('zählt eine gewählte Datei als Eingabe', async () => {
  const { watch, reload, settle } = setup()
  const field = document.createElement('input')
  field.type = 'file'
  document.body.append(field)
  Object.defineProperty(field, 'files', {
    value: [new File(['erfunden'], 'seite-1.jpg')],
  })
  field.dispatchEvent(new Event('input', { bubbles: true }))
  watch.noteServerBuild('neu-2')
  await settle()
  expect(reload).not.toHaveBeenCalled()
  expect(watch.current()).toBe('available')
})

function formWithField() {
  const form = document.createElement('form')
  const field = document.createElement('input')
  const button = document.createElement('button')
  button.type = 'button'
  button.textContent = 'Passwort erzeugen'
  form.append(field, button)
  document.body.append(form)
  return { form, field, button }
}

it('zählt einen Knopf in einem Formular als Eingabe, auch wenn er ein Feld ohne Eingabe-Ereignis füllt', async () => {
  const { watch, reload, settle } = setup()
  const { field, button } = formWithField()
  button.click()
  field.value = 'erzeugtes-Kennwort-7Q'
  watch.noteServerBuild('neu-2')
  await settle()
  expect(reload).not.toHaveBeenCalled()
  expect(watch.current()).toBe('available')
})

it('zählt ein in einem Formular geleertes, noch nicht gesendetes Feld als Eingabe', async () => {
  const { watch, reload, settle } = setup()
  const { field } = formWithField()
  field.value = ''
  field.dispatchEvent(new Event('input', { bubbles: true }))
  watch.noteServerBuild('neu-2')
  await settle()
  expect(reload).not.toHaveBeenCalled()
})

it('lädt nach dem Senden eines Formulars neu, sobald es geleert ist', async () => {
  const { watch, reload, settle } = setup()
  const { form, field } = formWithField()
  field.value = 'neues-konto'
  field.dispatchEvent(new Event('input', { bubbles: true }))
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  field.value = ''
  watch.noteServerBuild('neu-2')
  await settle()
  expect(reload).toHaveBeenCalledTimes(1)
})

it('lädt nach einem abgelehnten Senden nicht neu, solange die Eingabe noch dasteht', async () => {
  const { watch, reload, settle } = setup()
  const { form, field } = formWithField()
  field.value = 'zu kurz'
  field.dispatchEvent(new Event('input', { bubbles: true }))
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  watch.noteServerBuild('neu-2')
  await settle()
  expect(reload).not.toHaveBeenCalled()
  expect(watch.current()).toBe('available')
})

it('vergisst das Neuladen, sobald die neue Version geladen ist, damit ein späteres Update wieder von selbst lädt', async () => {
  const switched = await afterReloadFor('neu-2')
  switched.stop()
  // The server is rolled back to alt-1, the page of alt-1 sees neu-2 again.
  const { watch, reload, settle } = setup({ ownBuild: 'alt-1' })
  watch.noteServerBuild('neu-2')
  await settle()
  expect(reload).toHaveBeenCalledTimes(1)
})

it('vergisst das Neuladen auch, wenn es eine noch neuere Version gebracht hat', async () => {
  // Page alt-1 reloaded for neu-2, but the server was at neu-3 already. Later
  // it is rolled back to neu-2: the page of neu-3 must reload by itself.
  const { watch, reload, settle } = await afterReloadFor('neu-3')
  watch.noteServerBuild('neu-2')
  await settle()
  expect(reload).toHaveBeenCalledTimes(1)
})

it('zeigt bei einer unpassenden Antwort keinen Update-Hinweis, wenn der Server dieselbe Version nennt', () => {
  const { watch } = setup()
  watch.noteServerBuild('alt-1')
  expect(watch.reportOutdatedResponse('alt-1')).toBe(false)
  expect(watch.current()).toBe('none')
})

it('zeigt bei einer unpassenden Antwort ohne Versionskennung keinen Update-Hinweis, auch wenn eine frühere Antwort eine neue Version nannte', async () => {
  const { watch, settle } = setup()
  typeInto()
  watch.noteServerBuild('neu-2')
  expect(watch.reportOutdatedResponse(undefined)).toBe(false)
  await settle()
  expect(watch.current()).toBe('available')
})

it('zeigt bei einer unpassenden Antwort den Update-Hinweis, wenn der Server eine andere Version nennt', async () => {
  const { watch, settle } = setup()
  typeInto()
  watch.noteServerBuild('neu-2')
  expect(watch.reportOutdatedResponse('neu-2')).toBe(true)
  expect(watch.current()).toBe('outdated')
  await settle()
})

it('lädt nicht neu, solange die Seite noch Arbeit festhält', async () => {
  const { watch, reload, settle } = setup()
  void watch.holdWhile(new Promise(() => {}))
  watch.noteServerBuild('neu-2')
  await settle()
  expect(reload).not.toHaveBeenCalled()
  expect(watch.current()).toBe('available')
})

it('gibt festgehaltene Arbeit kurz nach ihrem Ende wieder frei', async () => {
  const { watch, reload, settle } = setup()
  await watch.holdWhile(Promise.resolve())
  await new Promise((resolve) => setTimeout(resolve, 250))
  watch.noteServerBuild('neu-2')
  await settle()
  expect(reload).toHaveBeenCalledTimes(1)
})

it('zählt ein eben geleertes Suchfeld noch kurz als Eingabe', async () => {
  let clock = 50_000
  const { watch, reload, settle } = setup({ now: () => clock })
  const field = typeInto()
  field.value = ''
  field.dispatchEvent(new Event('input', { bubbles: true }))
  clock += 500
  watch.noteServerBuild('neu-2')
  await settle()
  expect(reload).not.toHaveBeenCalled()
})

it('zählt ein geleertes Suchfeld nach einer Sekunde nicht mehr als Eingabe', async () => {
  let clock = 50_000
  const { watch, reload, settle } = setup({ now: () => clock })
  const field = typeInto()
  field.value = ''
  field.dispatchEvent(new Event('input', { bubbles: true }))
  clock += 1000
  watch.noteServerBuild('neu-2')
  await settle()
  expect(reload).toHaveBeenCalledTimes(1)
})

it('prüft eine unpassende Antwort gegen die Version, die genau diese Antwort nannte', async () => {
  const { parseResponse, withBuild, updateWatch } = await freshApi()
  const report = vi.spyOn(updateWatch, 'reportOutdatedResponse')
  const broken = { setupRequired: false, account: null }
  expect(() =>
    parseResponse(sessionResponseSchema, withBuild(broken, 'neu-2')),
  ).toThrow()
  expect(report).toHaveBeenLastCalledWith('neu-2')
  expect(() =>
    parseResponse(sessionResponseSchema, {
      setupRequired: false,
      account: null,
    }),
  ).toThrow()
  expect(report).toHaveBeenLastCalledWith(undefined)
})

it('liest Antworten mit unbekannten Feldern und lässt diese weg', async () => {
  const { parseResponse, updateWatch } = await freshApi()
  const session = parseResponse(sessionResponseSchema, {
    setupRequired: false,
    account: { id: 7, username: 'ina', displayName: 'Ina', avatar: 'fuchs' },
    csrfToken: 'token-1',
    timeZone: 'Europe/Berlin',
    sourceUrl: 'https://github.com/FrankMudhenn/postfuchs',
    // Unknown to this page; timeZone above is known since #84.
    neuesFeld: 'ab Version 2',
  })
  expect(session).toEqual({
    setupRequired: false,
    account: { id: 7, username: 'ina', displayName: 'Ina' },
    csrfToken: 'token-1',
    timeZone: 'Europe/Berlin',
    sourceUrl: 'https://github.com/FrankMudhenn/postfuchs',
  })

  const accounts = parseResponse(accountListSchema, [
    { id: 1, username: 'a', displayName: 'A', createdAt: '2026-11-01' },
    {
      id: 2,
      username: 'b',
      displayName: 'B',
      createdAt: '2026-11-02',
      role: 'gast',
    },
  ])
  expect(accounts).toEqual([
    { id: 1, username: 'a', displayName: 'A', createdAt: '2026-11-01' },
    { id: 2, username: 'b', displayName: 'B', createdAt: '2026-11-02' },
  ])
  expect(updateWatch.current()).toBe('none')
})

it('meldet eine Antwort, der ein Feld fehlt, als Fehler, ohne bekannte neue Version nicht als Update', async () => {
  // In unit tests, the page has no build (as in development).
  const { parseResponse, errorMessage, OutdatedResponseError, updateWatch } =
    await freshApi()
  const answer = {
    setupRequired: false,
    account: null,
    timeZone: 'Europe/Berlin',
    sourceUrl: 'https://github.com/FrankMudhenn/postfuchs',
  }
  let thrown: unknown
  expect(() => {
    try {
      parseResponse(sessionResponseSchema, answer)
    } catch (error) {
      thrown = error
      throw error
    }
  }).toThrow(OutdatedResponseError)
  expect(errorMessage(thrown)).toBe(
    'Die Anfrage konnte nicht verarbeitet werden.',
  )
  expect(updateWatch.current()).toBe('none')
  // The answer itself stays as it came.
  expect(answer).toEqual({
    setupRequired: false,
    account: null,
    timeZone: 'Europe/Berlin',
    sourceUrl: 'https://github.com/FrankMudhenn/postfuchs',
  })
})

// Issue #155: during two updates in quick succession, answers may name the
// builds out of order (neu-2, neu-3, then a late answer of neu-2 again).

/** What the page remembers across its own reload, as "from>to". */
const rememberedReload = () =>
  window.sessionStorage.getItem('postfuchs-reloaded-for-build')

it('sieht eine verspätete Antwort einer schon gesehenen Version nicht noch einmal als neu an (#155)', async () => {
  const before = setup()
  before.watch.noteServerBuild('neu-2')
  before.watch.noteServerBuild('neu-3')
  before.watch.noteServerBuild('neu-2')
  await before.settle()
  expect(before.updateServiceWorker).toHaveBeenCalledTimes(2)
  expect(before.reload).toHaveBeenCalledTimes(1)
  expect(rememberedReload()).toBe('alt-1>neu-3')
  before.stop()

  // The reload brought the same page; the server names neu-3.
  const { watch, reload, settle } = setup({ ownBuild: 'alt-1' })
  watch.noteServerBuild('neu-3')
  await settle()
  expect(reload).not.toHaveBeenCalled()
  expect(watch.current()).toBe('available')
})

it('der Knopf merkt sich nach einer verspäteten Antwort die zuletzt genannte Version (#155)', async () => {
  const { watch, reload, settle } = setup()
  typeInto()
  watch.noteServerBuild('neu-2')
  watch.noteServerBuild('neu-3')
  await settle()
  expect(watch.current()).toBe('available')
  watch.noteServerBuild('neu-2')
  const done = watch.reloadNow()
  await settle()
  await done
  expect(reload).toHaveBeenCalledTimes(1)
  expect(rememberedReload()).toBe('alt-1>neu-3')
})

it('eine verspätete unpassende Antwort zeigt den Hinweis, ändert aber nicht das Ziel des Knopfs (#155)', async () => {
  const { watch, reload, settle } = setup()
  typeInto()
  watch.noteServerBuild('neu-2')
  watch.noteServerBuild('neu-3')
  await settle()
  expect(watch.reportOutdatedResponse('neu-2')).toBe(true)
  expect(watch.current()).toBe('outdated')
  const done = watch.reloadNow()
  await settle()
  await done
  expect(reload).toHaveBeenCalledTimes(1)
  expect(rememberedReload()).toBe('alt-1>neu-3')
})

it('nimmt nach vertauschten Antworten eine wirklich neue Version wieder an (#155)', async () => {
  const { watch, reload, updateServiceWorker, settle } = setup()
  watch.noteServerBuild('neu-2')
  watch.noteServerBuild('neu-3')
  watch.noteServerBuild('neu-2')
  watch.noteServerBuild('neu-4')
  await settle()
  expect(updateServiceWorker).toHaveBeenCalledTimes(3)
  expect(reload).toHaveBeenCalledTimes(1)
  expect(rememberedReload()).toBe('alt-1>neu-4')
})

it('lädt bei einem Rückbau innerhalb derselben offenen Seite nie von selbst neu, der Hinweis bleibt (#155)', async () => {
  const before = setup()
  typeInto()
  before.watch.noteServerBuild('neu-2')
  before.watch.noteServerBuild('neu-3')
  await before.settle()
  expect(before.watch.current()).toBe('available')

  // The server is rolled back to neu-2 and names it in every answer now.
  before.watch.noteServerBuild('neu-2')
  before.watch.noteServerBuild('neu-2')
  before.watch.noteServerBuild('neu-2')
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(before.updateServiceWorker).toHaveBeenCalledTimes(2)
  expect(before.reload).not.toHaveBeenCalled()
  expect(before.watch.current()).toBe('available')

  // The button still reloads; it remembers neu-3, the build named last
  // before the rollback.
  const done = before.watch.reloadNow()
  await before.settle()
  await done
  expect(before.reload).toHaveBeenCalledTimes(1)
  expect(rememberedReload()).toBe('alt-1>neu-3')
  before.stop()
  document.body.replaceChildren()

  // The reload brought neu-2: that page forgets the reload, so a later
  // update reloads by itself again.
  setup({ ownBuild: 'neu-2' })
  expect(rememberedReload()).toBeNull()
})
