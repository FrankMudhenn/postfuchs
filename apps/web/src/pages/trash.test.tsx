import '@testing-library/jest-dom/vitest'
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query'
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { SaveNoticeProvider } from '@/components/save-notice'
import { backupOptions } from '@/lib/backup'
import { setServerTimeZone } from '@/lib/calendar'
import { setLanguage } from '@/lib/i18n'
import { letterCount } from '@/lib/trash'
import { TrashPage } from './trash'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const first = {
  id: 31,
  letterDate: '2026-11-10',
  receivedAt: '2026-11-21T12:00:00.000Z',
  senderName: 'Muster Versand',
  summary: 'Einladung zum Papierfest',
  originalFileName: 'muster.pdf',
  source: 'privat',
  legacy: true,
  deletedAt: '2026-11-22T12:00:00.000Z',
  deletedBy: 'Erika',
  purgeAt: '2026-12-22T12:00:00.000Z',
  rescannedAt: '2026-11-23T12:00:00.000Z',
  openPayments: 1,
  paidPayments: 1,
  purgeStartedAt: null,
}

const second = {
  ...first,
  id: 42,
  letterDate: null,
  senderName: 'Beispiel Post',
  summary: null,
  originalFileName: 'beispiel.pdf',
  deletedBy: null,
  source: 'scan',
  legacy: false,
  rescannedAt: null,
  openPayments: 0,
  paidPayments: 0,
}

// No backup set up: the question says nothing about the NAS.
const noBackup = {
  enabled: false,
  target: null,
  folderAvailable: false,
  sftp: null,
  smb: null,
  webdav: null,
  ftp: null,
  scheduleHour: 3,
  keepDays: 7,
  warnAfterDays: 3,
  running: null,
  lastSuccess: null,
  lastRun: null,
  nextAttemptAt: null,
  damagedCopies: null,
  notice: null,
}

function renderTrash(fetchMock: typeof fetch) {
  vi.stubGlobal('fetch', fetchMock)
  const client = new QueryClient()
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <SaveNoticeProvider>
          <TrashPage />
        </SaveNoticeProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return client
}

it('shows the metadata and restores the ID belonging to a card', async () => {
  const user = userEvent.setup()
  let restored = false
  const fetchMock = vi.fn<typeof fetch>(async (input) => {
    // The question about deleting for good also asks for the backup (#69).
    if (input === '/api/backup') return Response.json(noBackup)
    if (input === '/api/trash')
      return Response.json({
        items: restored ? [second] : [first, second],
        retentionDays: 30,
        listedAt: '2026-11-23T13:00:00.000Z',
      })
    restored = true
    return Response.json({ count: 1 })
  })
  renderTrash(fetchMock)
  const row = within(
    await screen.findByRole('region', { name: 'Muster Versand' }),
  )
  for (const value of [
    '10.11.2026',
    'Einladung zum Papierfest',
    'Privat',
    'Altbestand',
    'Gelöscht am 22.11.2026 von Erika',
    'Wird am 22.12.2026 endgültig gelöscht',
    'Am 23.11.2026 erneut eingescannt. Stell ihn wieder her, statt ihn neu abzulegen.',
    '1 offene Zahlung',
    '1 bezahlte Zahlung',
  ])
    expect(row.getByText(value, { exact: true })).toBeVisible()
  const other = within(screen.getByRole('region', { name: 'Beispiel Post' }))
  expect(other.getByText('21.11.2026')).toBeVisible()
  expect(other.getByText('beispiel.pdf')).toBeVisible()
  expect(
    other.getByText('Gelöscht am 22.11.2026', { exact: true }),
  ).toBeVisible()

  expect(
    screen.queryByRole('group', { name: 'Ausgewählte Briefe' }),
  ).not.toBeInTheDocument()
  const checkbox = row.getByRole('checkbox')
  await user.click(checkbox)
  const bottom = within(
    screen.getByRole('group', { name: 'Ausgewählte Briefe' }),
  )
  expect(bottom.getByRole('button', { name: 'Wiederherstellen' })).toBeEnabled()
  expect(
    bottom.getByRole('button', { name: 'Endgültig löschen' }),
  ).toBeEnabled()
  await user.click(checkbox)
  await user.click(row.getByRole('button', { name: 'Wiederherstellen' }))
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/trash/restore',
    expect.objectContaining({ method: 'POST', body: '{"ids":[31]}' }),
  )
  const notice = await screen.findByText('1 Brief wiederhergestellt.', {
    exact: true,
  })
  expect(notice).toBeVisible()
  expect(notice.closest('[aria-live="polite"]')).toBeInTheDocument()
})

function renderPendingTrash() {
  const pending = Promise.withResolvers<Response>()
  const fetchMock = vi.fn<typeof fetch>(async (input) => {
    if (input === '/api/backup') return Response.json(noBackup)
    if (input === '/api/trash')
      return Response.json({
        items: [first, second],
        retentionDays: 30,
        listedAt: '2026-11-23T13:00:00.000Z',
      })
    return pending.promise
  })
  renderTrash(fetchMock)
  return {
    pending,
    writes: () =>
      fetchMock.mock.calls.filter(([, options]) => options?.method === 'POST'),
  }
}

it('restores a letter once when its restore button is clicked twice', async () => {
  const user = userEvent.setup()
  const { pending, writes } = renderPendingTrash()
  const card = within(
    await screen.findByRole('region', { name: 'Muster Versand' }),
  )
  const restore = card.getByRole('button', { name: 'Wiederherstellen' })
  const purge = card.getByRole('button', { name: 'Endgültig löschen' })
  const otherRestore = within(
    screen.getByRole('region', { name: 'Beispiel Post' }),
  ).getByRole('button', { name: 'Wiederherstellen' })

  await act(async () => {
    // Both events reach the handler before React disables the button.
    restore.click()
    expect(restore).toBeEnabled()
    restore.click()
  })
  await waitFor(() => expect(restore).toHaveAttribute('aria-busy', 'true'))
  expect(screen.getAllByRole('button', { busy: true })).toEqual([restore])
  expect(restore).toBeDisabled()
  expect(
    card.getByText('Wird wiederhergestellt …', { exact: true }),
  ).toHaveAttribute('aria-live', 'polite')
  expect(purge).toBeDisabled()
  expect(purge).not.toHaveAttribute('aria-busy')
  expect(otherRestore).toBeDisabled()
  expect(otherRestore).not.toHaveAttribute('aria-busy')

  await user.click(restore)
  expect(writes()).toEqual([
    [
      '/api/trash/restore',
      expect.objectContaining({ method: 'POST', body: '{"ids":[31]}' }),
    ],
  ])
  pending.resolve(Response.json({ count: 1 }))
  expect(await screen.findByText('1 Brief wiederhergestellt.')).toBeVisible()
})

it('permanently deletes a letter once and keeps the dialog open while the request runs', async () => {
  const user = userEvent.setup()
  const { pending, writes } = renderPendingTrash()
  const card = within(
    await screen.findByRole('region', { name: 'Muster Versand' }),
  )
  await user.click(card.getByRole('button', { name: 'Endgültig löschen' }))
  const confirmation = screen.getByRole('dialog', {
    name: '1 Brief endgültig löschen?',
  })
  const dialog = within(confirmation)
  const purge = dialog.getByRole('button', { name: 'Endgültig löschen' })
  await act(async () => {
    purge.click()
    expect(purge).toBeEnabled()
    purge.click()
  })
  await waitFor(() => expect(purge).toHaveAttribute('aria-busy', 'true'))
  expect(purge).toBeDisabled()
  expect(dialog.getByText('Wird gelöscht …', { exact: true })).toHaveAttribute(
    'aria-live',
    'polite',
  )
  expect(dialog.getByRole('button', { name: 'Abbrechen' })).toBeDisabled()
  expect(dialog.getByRole('button', { name: 'Schließen' })).toBeDisabled()
  await user.keyboard('{Escape}')
  expect(confirmation).toBeVisible()
  await user.click(purge)
  expect(writes()).toEqual([
    [
      '/api/trash/purge',
      expect.objectContaining({
        method: 'POST',
        body: '{"ids":[31],"seenAt":"2026-11-23T13:00:00.000Z"}',
      }),
    ],
  ])
  pending.resolve(Response.json({ count: 1 }))
  expect(await screen.findByText('1 Brief endgültig gelöscht.')).toBeVisible()
  expect(confirmation).not.toBeInTheDocument()
})

it('aborts permanent deletion offline, closes the confirmation and keeps the letter', async () => {
  const user = userEvent.setup()
  const { writes } = renderPendingTrash()
  const panel = await screen.findByRole('region', { name: 'Muster Versand' })
  const card = within(panel)
  const opener = card.getByRole('button', { name: 'Endgültig löschen' })
  await user.click(opener)
  const confirmation = screen.getByRole('dialog', {
    name: '1 Brief endgültig löschen?',
  })
  const dialog = within(confirmation)
  onTestFinished(() => onlineManager.setOnline(true))
  act(() => onlineManager.setOnline(false))
  await user.click(dialog.getByRole('button', { name: 'Endgültig löschen' }))

  const offline = await screen.findByText(
    'Keine Verbindung. Es wurde nichts gespeichert. Versuch es noch einmal, wenn du wieder online bist.',
  )
  expect(offline).toHaveAttribute('role', 'alert')
  expect(confirmation).not.toBeInTheDocument()
  expect(
    screen.getByRole('button', { name: 'Meldung schließen' }),
  ).toBeEnabled()
  expect(opener).toBeEnabled()
  expect(card.getByRole('button', { name: 'Wiederherstellen' })).toBeEnabled()
  expect(writes()).toEqual([])
  await act(async () => onlineManager.setOnline(true))
  expect(writes()).toEqual([])
  expect(offline).toBeVisible()
  expect(panel).toBeVisible()
})

it('blocks a letter restore started immediately after restoring the selection', async () => {
  const user = userEvent.setup()
  const { pending, writes } = renderPendingTrash()
  await user.click(
    await screen.findByRole('checkbox', { name: 'Alle sichtbaren auswählen' }),
  )
  const top = within(screen.getByRole('group', { name: 'Auswahl' }))
  const bottom = within(
    screen.getByRole('group', { name: 'Ausgewählte Briefe' }),
  )
  const restore = bottom.getByRole('button', { name: 'Wiederherstellen' })
  const restoreLetter = within(
    screen.getByRole('region', { name: 'Muster Versand' }),
  ).getByRole('button', { name: 'Wiederherstellen' })
  const restoreAtTop = top.getByRole('button', { name: 'Wiederherstellen' })

  await act(async () => {
    restore.click()
    expect(restoreLetter).toBeEnabled()
    restoreLetter.click()
  })
  expect(writes()).toEqual([
    [
      '/api/trash/restore',
      expect.objectContaining({ method: 'POST', body: '{"ids":[31,42]}' }),
    ],
  ])
  await waitFor(() => expect(restore).toHaveAttribute('aria-busy', 'true'))
  expect(
    bottom.getByText('Wird wiederhergestellt …', { exact: true }),
  ).toHaveAttribute('aria-live', 'polite')
  expect(restoreAtTop).toBeDisabled()
  expect(restoreAtTop).not.toHaveAttribute('aria-busy')
  expect(restoreLetter).toBeDisabled()
  expect(restoreLetter).not.toHaveAttribute('aria-busy')
  expect(top.getByRole('button', { name: 'Endgültig löschen' })).toBeDisabled()
  expect(
    bottom.getByRole('button', { name: 'Endgültig löschen' }),
  ).toBeDisabled()

  pending.resolve(Response.json({ count: 2 }))
  expect(await screen.findByText('2 Briefe wiederhergestellt.')).toBeVisible()
})

it('confirms a batch purge, closes the question on a server conflict, and deletes after a new confirmation', async () => {
  const user = userEvent.setup()
  let attempts = 0
  const fetchMock = vi.fn<typeof fetch>(async (input) => {
    // The question about deleting for good also asks for the backup (#69).
    if (input === '/api/backup') return Response.json(noBackup)
    if (input === '/api/trash')
      return Response.json({
        items: attempts >= 2 ? [] : [first, second],
        retentionDays: 30,
        listedAt: '2026-11-23T13:00:00.000Z',
      })
    attempts += 1
    return attempts === 1
      ? Response.json(
          { message: 'Ein Brief wird gerade noch verarbeitet …' },
          { status: 409 },
        )
      : Response.json({ count: 2 })
  })
  renderTrash(fetchMock)
  await user.click(
    await screen.findByRole('checkbox', { name: 'Alle sichtbaren auswählen' }),
  )
  const selection = within(screen.getByRole('group', { name: 'Auswahl' }))
  await user.click(selection.getByRole('button', { name: 'Endgültig löschen' }))
  const dialog = within(
    screen.getByRole('dialog', { name: '2 Briefe endgültig löschen?' }),
  )
  expect(
    dialog.getByText(
      'Das lässt sich nicht rückgängig machen. Original, Texterkennung und alle Angaben zu diesen Briefen werden gelöscht. Bezahlte Zahlungen bleiben ohne Brief unter „Erledigt“. Notizen und Wiedervorlagen dieser Briefe werden mitgelöscht.',
    ),
  ).toBeVisible()
  expect(attempts).toBe(0)
  await user.click(dialog.getByRole('button', { name: 'Endgültig löschen' }))
  // The refusal closes the question; the notice says why, and deleting needs
  // a new confirmation with the reloaded list.
  const notice = await screen.findByText(
    'Ein Brief wird gerade noch verarbeitet …',
    { exact: true },
  )
  expect(notice).toBeVisible()
  expect(notice).toHaveAttribute('role', 'alert')
  expect(
    screen.getByRole('button', { name: 'Meldung schließen' }),
  ).toBeVisible()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  await user.click(
    within(screen.getByRole('group', { name: 'Auswahl' })).getByRole('button', {
      name: 'Endgültig löschen',
    }),
  )
  await user.click(
    within(
      screen.getByRole('dialog', { name: '2 Briefe endgültig löschen?' }),
    ).getByRole('button', { name: 'Endgültig löschen' }),
  )
  expect(
    await screen.findByText(
      'Der Papierkorb ist leer. Gelöschte Briefe bleiben hier 30 Tage, dann löscht PostFuchs sie endgültig.',
    ),
  ).toBeVisible()
  expect(
    fetchMock.mock.calls.filter(([path]) => path === '/api/trash/purge'),
  ).toEqual([
    [
      '/api/trash/purge',
      expect.objectContaining({
        method: 'POST',
        body: '{"ids":[31,42],"seenAt":"2026-11-23T13:00:00.000Z"}',
      }),
    ],
    [
      '/api/trash/purge',
      expect.objectContaining({
        method: 'POST',
        body: '{"ids":[31,42],"seenAt":"2026-11-23T13:00:00.000Z"}',
      }),
    ],
  ])
})

it('shows a letter being deleted for good without actions, and warns about a new scan before deleting', async () => {
  const user = userEvent.setup()
  const purging = {
    ...second,
    id: 53,
    senderName: 'Wird Gelöscht AG',
    // Started long ago: the deletion is stuck.
    purgeStartedAt: '2026-01-01T00:00:00.000Z',
  }
  renderTrash(
    vi.fn<typeof fetch>(async () =>
      Response.json({
        items: [first, purging],
        retentionDays: 30,
        listedAt: '2026-11-23T13:00:00.000Z',
      }),
    ),
  )
  const stuck = within(
    await screen.findByRole('region', { name: 'Wird Gelöscht AG' }),
  )
  expect(
    stuck.getByText(
      'Das endgültige Löschen hängt. PostFuchs versucht es jede Stunde erneut.',
    ),
  ).toBeVisible()
  expect(stuck.queryByRole('button')).not.toBeInTheDocument()
  expect(stuck.queryByRole('checkbox')).not.toBeInTheDocument()

  const rescanned = within(
    screen.getByRole('region', { name: 'Muster Versand' }),
  )
  await user.click(rescanned.getByRole('button', { name: 'Endgültig löschen' }))
  const dialog = within(
    screen.getByRole('dialog', { name: '1 Brief endgültig löschen?' }),
  )
  expect(
    dialog.getByText(
      'Darunter ist ein Brief, der erneut eingescannt wurde. Auch der neue Scan wird damit gelöscht.',
    ),
  ).toBeVisible()
})

it.each([
  {
    now: '2026-12-05T23:30:00Z',
    settings: { enabled: true, keepWeeks: 4, keepMonths: 12, keepYears: 3 },
    text: 'In der Sicherung auf dem NAS können endgültig gelöschte Briefe noch eine Weile stehen, längstens bis etwa Januar 2028. Wie lange genau, hängt davon ab, wann der Brief zuletzt gesichert wurde: Ein Brief, der erst kurz vor dem Löschen dazukam, ist oft schon nach wenigen Tagen oder Wochen auch dort weg. Solange er dort steht, lässt er sich zurückholen.',
  },
  {
    now: '2026-12-05T23:30:00Z',
    settings: { enabled: true, keepWeeks: 4, keepMonths: 12, keepYears: 0 },
    text: 'In der Sicherung auf dem NAS können endgültig gelöschte Briefe noch eine Weile stehen, längstens bis etwa November 2027. Wie lange genau, hängt davon ab, wann der Brief zuletzt gesichert wurde: Ein Brief, der erst kurz vor dem Löschen dazukam, ist oft schon nach wenigen Tagen oder Wochen auch dort weg. Solange er dort steht, lässt er sich zurückholen.',
  },
  {
    now: '2026-12-05T23:30:00Z',
    settings: { enabled: true, keepWeeks: 4, keepMonths: 0, keepYears: 0 },
    text: 'In der Sicherung auf dem NAS können endgültig gelöschte Briefe noch eine Weile stehen, längstens bis etwa 28. Dezember 2026. Wie lange genau, hängt davon ab, wann der Brief zuletzt gesichert wurde: Ein Brief, der erst kurz vor dem Löschen dazukam, ist oft schon nach wenigen Tagen oder Wochen auch dort weg. Solange er dort steht, lässt er sich zurückholen.',
  },
  {
    now: '2026-12-05T23:30:00Z',
    settings: { enabled: true, keepWeeks: 0, keepMonths: 0, keepYears: 0 },
    text: 'In der Sicherung auf dem NAS können endgültig gelöschte Briefe noch eine Weile stehen, längstens bis etwa 13. Dezember 2026. Wie lange genau, hängt davon ab, wann der Brief zuletzt gesichert wurde: Ein Brief, der erst kurz vor dem Löschen dazukam, ist oft schon nach wenigen Tagen oder Wochen auch dort weg. Solange er dort steht, lässt er sich zurückholen.',
  },
  {
    now: '2026-12-05T23:30:00Z',
    settings: { enabled: true },
    text: 'In der Sicherung auf dem NAS können endgültig gelöschte Briefe noch eine Weile stehen, längstens bis etwa Januar 2028. Wie lange genau, hängt davon ab, wann der Brief zuletzt gesichert wurde: Ein Brief, der erst kurz vor dem Löschen dazukam, ist oft schon nach wenigen Tagen oder Wochen auch dort weg. Solange er dort steht, lässt er sich zurückholen.',
  },
  {
    now: '2026-12-05T23:30:00Z',
    settings: { enabled: false },
    text: null,
  },
  {
    // First backed up at 03:00 today, deleted at noon: the date is only the
    // longest possible time, so the sentence must not promise it.
    now: '2026-12-06T11:00:00Z',
    settings: { enabled: true, keepWeeks: 4, keepMonths: 12, keepYears: 3 },
    text: 'In der Sicherung auf dem NAS können endgültig gelöschte Briefe noch eine Weile stehen, längstens bis etwa Januar 2028. Wie lange genau, hängt davon ab, wann der Brief zuletzt gesichert wurde: Ein Brief, der erst kurz vor dem Löschen dazukam, ist oft schon nach wenigen Tagen oder Wochen auch dort weg. Solange er dort steht, lässt er sich zurückholen.',
  },
])(
  'shows the NAS retention for $settings at $now',
  async ({ now, settings, text }) => {
    setServerTimeZone('Europe/Berlin')
    // 23:30 UTC on December 5 is already December 6 in the server's time zone.
    vi.setSystemTime(new Date(now))
    onTestFinished(() => {
      vi.useRealTimers()
      setServerTimeZone(new Intl.DateTimeFormat().resolvedOptions().timeZone)
    })
    const user = userEvent.setup()
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      if (input === '/api/backup')
        return Response.json({ ...noBackup, ...settings })
      return Response.json({
        items: [first, second],
        retentionDays: 30,
        listedAt: '2026-11-23T13:00:00.000Z',
      })
    })
    const client = renderTrash(fetchMock)
    await user.click(
      await screen.findByRole('checkbox', {
        name: 'Alle sichtbaren auswählen',
      }),
    )
    await user.click(
      within(screen.getByRole('group', { name: 'Auswahl' })).getByRole(
        'button',
        {
          name: 'Endgültig löschen',
        },
      ),
    )
    const dialog = within(
      screen.getByRole('dialog', { name: '2 Briefe endgültig löschen?' }),
    )
    if (text) {
      expect(await dialog.findByText(text)).toBeVisible()
    } else {
      await waitFor(() => {
        expect(
          client.getQueryState(backupOptions(client).queryKey)?.status,
        ).toBe('success')
      })
      expect(dialog.queryByText(/In der Sicherung auf dem NAS/u)).toBeNull()
    }
  },
)

function hangingReload(answer: { count: number }) {
  let listed = false
  return vi.fn<typeof fetch>(async (input) => {
    if (input === '/api/backup') return Response.json(noBackup)
    if (input === '/api/trash') {
      // Only the first list arrives; the reload after the change hangs.
      if (listed) return new Promise<Response>(() => {})
      listed = true
      return Response.json({
        items: [first, second],
        retentionDays: 30,
        listedAt: '2026-11-23T13:00:00.000Z',
      })
    }
    return Response.json(answer)
  })
}

it('removes a restored card at once and moves the focus to the next one', async () => {
  const user = userEvent.setup()
  renderTrash(hangingReload({ count: 1 }))
  const card = await screen.findByRole('region', { name: 'Muster Versand' })
  await user.click(
    within(card).getByRole('button', { name: 'Wiederherstellen' }),
  )

  expect(
    await screen.findByText('1 Brief wiederhergestellt.', { exact: true }),
  ).toBeVisible()
  expect(
    screen.queryByRole('region', { name: 'Muster Versand' }),
  ).not.toBeInTheDocument()
  expect(
    within(screen.getByRole('region', { name: 'Beispiel Post' })).getByRole(
      'button',
      { name: 'Wiederherstellen' },
    ),
  ).toHaveFocus()
})

it('removes a deleted card at once and moves the focus to the next one', async () => {
  const user = userEvent.setup()
  renderTrash(hangingReload({ count: 1 }))
  const card = await screen.findByRole('region', { name: 'Muster Versand' })
  await user.click(
    within(card).getByRole('button', { name: 'Endgültig löschen' }),
  )
  const dialog = within(
    screen.getByRole('dialog', { name: '1 Brief endgültig löschen?' }),
  )
  await user.click(dialog.getByRole('button', { name: 'Endgültig löschen' }))

  expect(
    await screen.findByText('1 Brief endgültig gelöscht.', { exact: true }),
  ).toBeVisible()
  expect(
    screen.queryByRole('region', { name: 'Muster Versand' }),
  ).not.toBeInTheDocument()
  const next = within(
    screen.getByRole('region', { name: 'Beispiel Post' }),
  ).getByRole('button', { name: 'Wiederherstellen' })
  await waitFor(() => expect(next).toHaveFocus())
})

describe('English bin', () => {
  afterEach(async () => {
    cleanup()
    vi.restoreAllMocks()
    await setLanguage('de')
    localStorage.clear()
  })

  it('shows bin actions and singular and plural payments', async () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-GB'])
    await setLanguage('en')
    renderTrash(async () =>
      Response.json({
        items: [first, { ...second, openPayments: 2 }],
        retentionDays: 30,
        listedAt: '2026-11-23T13:00:00.000Z',
      }),
    )

    expect(screen.getByRole('heading', { name: 'Bin' })).toBeVisible()
    expect(screen.getByRole('link', { name: 'Back to archive' })).toBeVisible()
    const firstCard = within(
      await screen.findByRole('region', { name: 'Muster Versand' }),
    )
    expect(firstCard.getByRole('button', { name: 'Restore' })).toBeVisible()
    expect(
      firstCard.getByRole('button', { name: 'Delete permanently' }),
    ).toBeVisible()
    expect(firstCard.getByText('1 open payment')).toBeVisible()
    const secondCard = within(
      screen.getByRole('region', { name: 'Beispiel Post' }),
    )
    expect(secondCard.getByText('2 open payments')).toBeVisible()
  })

  it('formats one letter and several letters using the active language', async () => {
    await setLanguage('en')
    expect(letterCount(1)).toBe('1 letter')
    expect(letterCount(1200)).toBe('1,200 letters')

    await setLanguage('de')
    expect(letterCount(1)).toBe('1 Brief')
    expect(letterCount(1200)).toBe('1.200 Briefe')
  })
})
