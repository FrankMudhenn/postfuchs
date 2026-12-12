import '@testing-library/jest-dom/vitest'
import {
  QueryClient,
  QueryClientProvider,
  useQueryClient,
} from '@tanstack/react-query'
import { useState } from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { SaveNoticeProvider } from '@/components/save-notice'
import { InstantSaveNote } from '@/components/settings-layout'
import { apiFetch } from './api'
import { useInstantSave } from './instant-save'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function BackupSwitch() {
  const client = useQueryClient()
  const [saved, setSaved] = useState(false)
  const setting = useInstantSave({
    saved,
    save: async (next) => {
      await apiFetch(client, '/api/settings/backup', {
        method: 'PUT',
        body: { automatic: next },
      })
      setSaved(next)
    },
    reload: async () => {
      const answer = (await apiFetch(client, '/api/settings/backup')) as {
        automatic: boolean
      }
      setSaved(answer.automatic)
    },
    successText: (next) =>
      `Gespeichert: Tägliche Sicherung ist ${next ? 'an' : 'aus'}.`,
    keptText: (current) =>
      `Die tägliche Sicherung ist weiterhin ${current ? 'an' : 'aus'}.`,
  })
  return (
    <div>
      <button
        type="button"
        role="switch"
        aria-checked={setting.value}
        aria-disabled={setting.blocked || undefined}
        aria-busy={setting.pending || undefined}
        onClick={(event) =>
          void setting.change(!setting.value, event.currentTarget)
        }
      >
        Tägliche Sicherung
      </button>
      <InstantSaveNote {...setting} />
    </div>
  )
}

function renderSwitch() {
  const fetchMock = vi.fn<typeof fetch>()
  vi.stubGlobal('fetch', fetchMock)
  const client = new QueryClient()
  render(
    <QueryClientProvider client={client}>
      <SaveNoticeProvider>
        <BackupSwitch />
      </SaveNoticeProvider>
    </QueryClientProvider>,
  )
  return {
    fetchMock,
    control: screen.getByRole('switch', { name: 'Tägliche Sicherung' }),
    user: userEvent.setup(),
  }
}

it('sends one request, keeps focus and restores the saved value on failure', async () => {
  const { fetchMock, control, user } = renderSwitch()
  const response = Promise.withResolvers<Response>()
  fetchMock.mockReturnValueOnce(response.promise)
  expect(control).not.toBeChecked()

  await user.click(control)
  expect(fetchMock).toHaveBeenCalledTimes(1)
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/settings/backup',
    expect.objectContaining({ method: 'PUT', body: '{"automatic":true}' }),
  )
  expect(control).toBeChecked()
  expect(control).toHaveFocus()
  expect(control).toBeEnabled()
  expect(control).toHaveAttribute('aria-disabled', 'true')
  expect(control).toHaveAttribute('aria-busy', 'true')
  expect(screen.getByText('Wird gespeichert …')).toBeVisible()

  await user.click(control)
  expect(fetchMock).toHaveBeenCalledTimes(1)
  await act(() => {
    response.resolve(
      Response.json(
        { message: 'Der Server antwortet gerade nicht.' },
        { status: 500 },
      ),
    )
  })

  expect(control).not.toBeChecked()
  expect(control).toHaveFocus()
  expect(control).not.toHaveAttribute('aria-disabled')
  expect(control).not.toHaveAttribute('aria-busy')
  expect(screen.getByRole('alert')).toHaveTextContent(
    /^Nicht gespeichert: Der Server antwortet gerade nicht\. Die tägliche Sicherung ist weiterhin aus\.$/u,
  )
  expect(screen.getByText('✕ Nicht gespeichert')).toBeVisible()

  const retry = Promise.withResolvers<Response>()
  fetchMock.mockReturnValueOnce(retry.promise)
  await user.click(control)
  expect(screen.queryByText('✕ Nicht gespeichert')).not.toBeInTheDocument()
  expect(screen.getByText('Wird gespeichert …')).toBeVisible()
  await act(() => retry.resolve(new Response(null, { status: 204 })))
  expect(control).toBeChecked()
})

it('announces success and shows the new saved value after the request finishes', async () => {
  const { fetchMock, control, user } = renderSwitch()
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }))

  await user.click(control)

  expect(fetchMock).toHaveBeenCalledTimes(1)
  expect(liveRegion()).toHaveTextContent(
    'Gespeichert: Tägliche Sicherung ist an.',
  )
  expect(control).toBeChecked()
  expect(control).not.toHaveAttribute('aria-busy')
  expect(screen.queryByText('Wird gespeichert …')).not.toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

it.each([true, false])(
  'shows the server value %s after checking an interrupted save',
  async (automatic) => {
    const { fetchMock, control, user } = renderSwitch()
    const reply = Promise.withResolvers<Response>()
    fetchMock
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockReturnValueOnce(reply.promise)

    await user.click(control)
    expect(screen.getByRole('status')).toHaveTextContent(
      'Speicherstand wird geprüft …',
    )
    expect(control).toHaveAttribute('aria-busy', 'true')
    expect(control).toHaveAttribute('aria-disabled', 'true')
    await user.click(control)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      '/api/settings/backup',
      expect.objectContaining({ method: 'GET' }),
    )

    await act(() => reply.resolve(Response.json({ automatic })))
    expect(control).toHaveAttribute('aria-checked', String(automatic))
    expect(control).not.toHaveAttribute('aria-disabled')
    expect(control).not.toHaveAttribute('aria-busy')
    expect(screen.getByRole('alert')).toHaveTextContent(
      /^Unklar, ob das gespeichert wurde\. Angezeigt ist jetzt der Stand von PostFuchs\.$/u,
    )
  },
)

it('keeps the control locked when the saved status could not be checked', async () => {
  const { fetchMock, control, user } = renderSwitch()
  fetchMock
    .mockRejectedValueOnce(new TypeError('Failed to fetch'))
    .mockRejectedValueOnce(new TypeError('Failed to fetch'))

  await user.click(control)
  expect(screen.getByRole('alert')).toHaveTextContent(
    /^Speicherstand unbekannt\. Lade die Seite neu\.$/u,
  )
  expect(control).toHaveAttribute('aria-disabled', 'true')
  expect(control).not.toHaveAttribute('aria-busy')
  await user.click(control)
  expect(fetchMock).toHaveBeenCalledTimes(2)
})

/** The one polite live region of the rendered tree (no status role, so it never collides with page messages). */
function liveRegion() {
  const regions = document.querySelectorAll<HTMLElement>('[aria-live="polite"]')
  expect(regions).toHaveLength(1)
  return regions[0]!
}
