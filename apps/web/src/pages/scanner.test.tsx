import '@testing-library/jest-dom/vitest'
import type { ScannerSettings } from '@postfuchs/shared'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { SaveNoticeProvider } from '@/components/save-notice'
import { ScannerPage } from './scanner'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const saved: ScannerSettings = {
  running: true,
  port: 2222,
  folders: ['post', 'privat'],
  hostKeys: [],
  legacyAlgorithms: false,
  legacyAvailable: true,
  accounts: [],
  lastHandshake: null,
}

function renderPage({
  put = () => Response.json({ ...saved, legacyAlgorithms: true }),
  add = () => Response.json(saved),
}: {
  put?: () => Response | Promise<Response>
  add?: () => Response | Promise<Response>
} = {}) {
  const requests: { method: string; path: string; body: unknown }[] = []
  vi.stubGlobal('fetch', (async (input, init) => {
    const path = String(input)
    const method = init?.method ?? 'GET'
    if (path === '/api/auth/session')
      return Response.json({
        account: { id: 1, username: 'testkonto', displayName: 'Testkonto' },
        setupRequired: false,
        csrfToken: 'test-token',
        timeZone: 'Europe/Vienna',
        sourceUrl: null,
      })
    if (path === '/api/scanner' && method === 'GET') return Response.json(saved)
    requests.push({
      method,
      path,
      body: init?.body ? (JSON.parse(String(init.body)) as unknown) : undefined,
    })
    if (path === '/api/scanner' && method === 'PUT') return put()
    if (path === '/api/scanner/accounts' && method === 'POST') return add()
    throw new Error(`Unexpected request: ${method} ${path}`)
  }) satisfies typeof fetch)
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  })
  render(
    <QueryClientProvider client={client}>
      <SaveNoticeProvider>
        <ScannerPage />
      </SaveNoticeProvider>
    </QueryClientProvider>,
  )
  return { requests, user: userEvent.setup() }
}

function olderScanners() {
  return screen.findByRole('checkbox', { name: 'Ältere Scanner zulassen' })
}

it('saves only the older-scanner setting while an account is being entered', async () => {
  const { requests, user } = renderPage()
  const toggle = await olderScanners()
  const username = screen.getByRole('textbox', { name: 'Benutzername' })
  const password = screen.getByRole('textbox', { name: 'Passwort' })
  await user.type(username, 'testsca')
  await user.type(password, 'angefang')
  await user.click(toggle)

  expect(
    await screen.findByText('Gespeichert: Ältere Scanner sind zugelassen.'),
  ).toBeVisible()
  expect(requests).toEqual([
    { method: 'PUT', path: '/api/scanner', body: { legacyAlgorithms: true } },
  ])
  expect(username).toHaveValue('testsca')
  expect(password).toHaveValue('angefang')
})

it('ignores a second click on the older-scanner setting while it saves', async () => {
  const reply = Promise.withResolvers<Response>()
  const { requests, user } = renderPage({ put: () => reply.promise })
  const toggle = await olderScanners()
  await user.click(toggle)
  await waitFor(() => expect(requests).toHaveLength(1))
  expect(toggle).toBeChecked()
  expect(toggle).toHaveAttribute('aria-busy', 'true')
  await user.click(toggle)
  expect(toggle).toBeChecked()
  expect(requests).toHaveLength(1)
  reply.resolve(Response.json({ ...saved, legacyAlgorithms: true }))
  expect(
    await screen.findByText('Gespeichert: Ältere Scanner sind zugelassen.'),
  ).toBeVisible()
  expect(requests).toHaveLength(1)
})

it('restores the older-scanner setting when the server rejects the change', async () => {
  const reply = Promise.withResolvers<Response>()
  const { user } = renderPage({ put: () => reply.promise })
  const toggle = await olderScanners()
  await user.click(toggle)
  expect(toggle).toBeChecked()
  reply.resolve(
    Response.json(
      { message: 'Der Scanner-Empfang ist gesperrt.' },
      { status: 409 },
    ),
  )
  expect(await screen.findByRole('alert')).toHaveTextContent(
    /^Nicht gespeichert: Der Scanner-Empfang ist gesperrt\. Ältere Scanner sind weiterhin nicht zugelassen\.$/u,
  )
  expect(toggle).not.toBeChecked()
})

it('creates an account once when the button is double-clicked', async () => {
  const reply = Promise.withResolvers<Response>()
  const { requests, user } = renderPage({ add: () => reply.promise })
  const username = await screen.findByRole('textbox', { name: 'Benutzername' })
  const password = screen.getByRole('textbox', { name: 'Passwort' })
  await user.type(username, 'testscan')
  await user.type(password, 'NurEinTest2026')
  const add = screen.getByRole('button', { name: 'Scanner-Konto anlegen' })
  await user.dblClick(add)
  await waitFor(() =>
    expect(requests).toEqual([
      {
        method: 'POST',
        path: '/api/scanner/accounts',
        body: { username: 'testscan', password: 'NurEinTest2026' },
      },
    ]),
  )
  expect(add).toBeDisabled()
  expect(add).toHaveAttribute('aria-busy', 'true')
  reply.resolve(Response.json(saved))
  expect(
    await screen.findByText('Gespeichert: Scanner-Konto „testscan“ angelegt.'),
  ).toBeVisible()
  expect(username).toHaveValue('')
  expect(password).toHaveValue('')
  expect(requests).toHaveLength(1)
})

it('explains which address and port count at the scanner', async () => {
  renderPage()
  expect(
    await screen.findByText(
      'Die Seite zeigt den Port im Container und die Adresse, unter der du sie geöffnet hast; hinter einem Vorschalt-Dienst oder Tunnel gilt die Adresse des Servers im Heimnetz. Hast du in .env mit POSTFUCHS_SFTP_PUBLISH einen anderen Port eingetragen, gilt am Scanner dieser Port.',
    ),
  ).toBeVisible()
  expect(
    screen.getByRole('link', {
      name: /Anleitung zur Scanner-Einrichtung auf GitHub/,
    }),
  ).toHaveAttribute(
    'href',
    'https://github.com/FrankMudhenn/postfuchs/blob/main/docs/scanner-einrichten.md',
  )
  expect(
    screen.getByText(/^Trag am Scanner ein Ziel „SFTP“ ein:/),
  ).toHaveTextContent(
    'Trag am Scanner ein Ziel „SFTP“ ein: Host-Adresse und Port-Nummer von dieser Seite (hast du in .env mit POSTFUCHS_SFTP_PUBLISH einen anderen Port eingetragen, diesen; nicht die am Scanner vorgegebene 22), Benutzername und Kennwort des Scanner-Kontos, als Anmeldeverfahren das Kennwort und als Serverschlüssel den eben importierten. Zielordner ohne Schrägstrich: „post“ (oder „privat“).',
  )
  expect(screen.queryByText(/docker-compose\.yml/)).toBeNull()
})
