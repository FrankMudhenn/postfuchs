// Issue #81: no route shows anything of a letter in the trash, except the
// trash itself. The routes are taken from the app, so a route added later is
// checked as well; a route with an unknown parameter makes this test fail
// until it says which value to use.
import { describe, expect, it } from 'vitest'
import { listRoutes } from '../src/app.js'
import { startTrashApp } from './trash-fixture.js'

// Invented words that occur only in the letter in the trash.
const markers = [
  'Echidnamarker',
  'Quokkamarker',
  'Wombatmarker',
  'Koalamarker',
  'Emumarker',
  'Dingomarker',
  'Platypusmarker',
]

// Routes that show letters in the trash on purpose.
const trashRoutes = new Set(['/api/trash'])

describe('routes and letters in the trash', () => {
  it('never show a letter in the trash or anything only it has', async () => {
    const context = await startTrashApp()
    const caseId = context.newCase('Emumarker Vorgang', 'Quokkamarker AG')
    const letter = context.letter({
      sender: 'Quokkamarker AG',
      summary: 'Wombatmarker Rechnung',
      ocrText: 'Erfundener Text Wombatmarker',
      caseId,
      tags: [{ name: 'Koalamarker', origin: 'ai' }],
    })
    context.sqlite
      .prepare('UPDATE document SET original_file_name = ? WHERE id = ?')
      .run('Platypusmarker.pdf', letter.id)
    const paymentId = context.payment({
      caseId,
      documentId: letter.id,
      recipient: 'Quokkamarker AG',
      referenceText: 'Wombatmarker 4711',
    })
    const contractId = context.contract('Dingomarker', 'Quokkamarker AG', [
      letter.id,
    ])
    // A letter that stays, so the lists are not simply empty.
    context.letter({ sender: 'Stadtwerke Beispiel', summary: 'Abschlag' })
    const senderId = context.senderId('Quokkamarker AG')
    const task = await context.send('POST', '/api/tasks', {
      documentId: letter.id,
      kind: 'frist',
      title: 'Echidnamarker Antrag abschicken',
      dueOn: '2026-12-03',
    })
    expect(task.statusCode, task.body).toBe(201)
    const taskId = task.json<{ id: number }>().id
    expect((await context.send('GET', '/api/payments')).body).toContain(
      'Echidnamarker',
    )
    expect(
      (await context.send('POST', '/api/trash', { ids: [letter.id] }))
        .statusCode,
    ).toBe(200)

    const values: Record<string, string> = {
      '/api/documents/:id': String(letter.id),
      '/api/payments/:id': String(paymentId),
      '/api/contracts/:id': String(contractId),
      '/api/tasks/:id': String(taskId),
      // Its sender is known only from this letter.
      '/api/senders/:id': String(senderId),
      // Its case has no other letter (#87, history of the case).
      '/api/cases/:id': String(caseId),
      // A transfer (#93) is the user's own record and covers only paid
      // payments, which stay visible on purpose (#81); this letter has none.
      '/api/transfers/:id': '999999',
    }
    const queries: Record<string, string[]> = {
      '/api/documents': [
        '',
        '?q=Wombatmarker',
        '?q=Quokkamarker',
        '?q=Echidnamarker',
        '?aufgabe=offen',
        `?absender=${senderId}`,
        '?schlagwort=Koalamarker',
        `?vorgang=${caseId}`,
      ],
      '/api/payments': ['', '?ansicht=erledigt', `?absender=${senderId}`],
      // The basket of the filing asks by number (#291).
      '/api/documents/selection': [`?ids=${letter.id}`],
    }
    const routes = listRoutes(context.app).filter(
      ({ method, url }) =>
        method === 'GET' && url.startsWith('/api/') && !trashRoutes.has(url),
    )
    expect(routes.map(({ url }) => url)).toEqual(
      expect.arrayContaining([
        '/api/documents',
        '/api/documents/filters',
        '/api/documents/:id',
        '/api/documents/:id/pdf',
        '/api/documents/:id/pages/:page',
        '/api/payments',
        '/api/payments/:id',
        '/api/contracts',
        '/api/contracts/:id',
        '/api/ingestion',
      ]),
    )

    const checked: string[] = []
    for (const { url } of routes) {
      let path = url
      for (const [prefix, value] of Object.entries(values))
        if (url.startsWith(prefix)) path = path.replace(':id', value)
      path = path
        .replace(':page', '1')
        .replace(':provider', 'anthropic')
        .replace(':algorithm', 'ed25519')
      expect({ url, path }).toEqual({ url, path: path.replace(/:\w+/gu, '') })
      for (const query of queries[url] ?? ['']) {
        const response = await context.send('GET', `${path}${query}`)
        // A route that fails shows nothing either; that must not count.
        // Only the routes of the letter's own rows may answer "not found".
        expect({
          route: `${path}${query}`,
          status: response.statusCode,
        }).toEqual({
          route: `${path}${query}`,
          status: url.includes(':id') ? 404 : 200,
        })
        const body = response.body
        for (const marker of markers)
          expect({
            route: `${path}${query}`,
            marker,
            found: body.includes(marker),
          }).toEqual({
            route: `${path}${query}`,
            marker,
            found: false,
          })
        checked.push(`${path}${query}`)
      }
    }
    // The routes of the letter itself answer "in the trash".
    for (const path of [
      `/api/documents/${letter.id}`,
      `/api/documents/${letter.id}/pdf`,
      `/api/documents/${letter.id}/pages/1`,
    ]) {
      expect(checked).toContain(path)
      const response = await context.send('GET', path)
      expect(response.statusCode).toBe(404)
      expect(response.json().code).toBe('in-trash')
    }
    expect(checked).toContain(`/api/documents/selection?ids=${letter.id}`)
    expect(checked).toContain(`/api/payments/${paymentId}`)
    expect(checked).toContain(`/api/contracts/${contractId}`)
    expect(checked).toContain(`/api/tasks/${taskId}/calendar.ics`)

    // The trash itself shows the letter.
    const trash = await context.send('GET', '/api/trash')
    expect(trash.statusCode).toBe(200)
    expect(trash.body).toContain('Wombatmarker Rechnung')
    expect(trash.body).not.toContain('Echidnamarker')
  })
})
