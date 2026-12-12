// Notes and follow-ups (#87): every note belongs to one letter; the history
// of a case shows the notes of all its letters. When a follow-up comes up
// under "Zu erledigen", the search, and the trash (#81).
import { statSync } from 'node:fs'
import { join } from 'node:path'
import type { FastifyBaseLogger } from 'fastify'
import type { HistoryEvent, TaskItem } from '@postfuchs/shared'
import { describe, expect, it, onTestFinished } from 'vitest'
import { openDatabase } from '../src/database.js'
import { addHistoryEntry } from '../src/notes/queries.js'
import { sweepTrash } from '../src/trash/trash.js'
import { notesApp } from './notes-fixture.js'

type T = Awaited<ReturnType<typeof notesApp>>

const recordedPayment = {
  event: 'payment-removed',
  params: {
    amountCents: 12050,
    currency: 'EUR',
    recipient: 'Stadtwerke Musterstadt',
  },
} satisfies HistoryEvent

it.each([
  { event: 'payment-deferred', params: '{"until":false}' },
  { event: 'unknown-event', params: '{"pages":51}' },
  { event: 'page-limit-released', params: '{"pages":' },
])(
  'keeps the stored text available for an unreadable history event ($event)',
  async ({ event, params }) => {
    const t = await notesApp()
    const documentId = t.letter()
    t.sqlite
      .prepare(
        `
    INSERT INTO note (document_id, kind, text, occurred_at, created_at,
      created_by_account_id, event, event_params)
    VALUES (?, 'notiz', 'Unterlagen liegen bereit.', '2026-11-22T11:00:00.000Z',
      '2026-11-22T11:00:00.000Z', ?, ?, ?)
  `,
      )
      .run(documentId, t.account.id, event, params)

    expect((await t.history(`documents/${documentId}`)).entries).toMatchObject([
      { text: 'Unterlagen liegen bereit.', event: null },
    ])
  },
)

describe('history of a case', () => {
  it.each([
    { tab: 'stale', status: 409, phone: '0123 100' },
    { tab: 'current', status: 200, phone: '0123 200' },
  ])(
    'preserves the conversation text when the $tab tab saves a phone correction',
    async ({ tab, status, phone }) => {
      const t = await notesApp()
      const documentId = t.letter()
      const note = {
        kind: 'telefonat',
        text: 'Rückruf erbeten.',
        contactName: 'Übungsstelle',
        contactPhone: '0123 100',
        occurredAt: '2026-11-22T10:00:00.000Z',
      }
      const noteId = await t.addNote({ documentId, ...note })
      const path = `/api/notes/${noteId}`
      const read = async () =>
        (await t.history(`documents/${documentId}`)).entries.find(
          ({ id }) => id === noteId,
        )

      t.setClock('2026-11-22T11:01:00.000Z')
      const corrected = {
        ...note,
        text: 'Rückruf erbeten. Die Unterlagen kommen per Post.',
      }
      const addedText = await t.client.send('PUT', path, corrected)
      expect(addedText.statusCode, addedText.body).toBe(200)
      expect(await read()).toMatchObject({
        text: 'Rückruf erbeten. Die Unterlagen kommen per Post.',
      })

      t.setClock('2026-11-22T11:02:00.000Z')
      const seen = tab === 'stale' ? note : corrected
      const saved = await t.client.send('PUT', path, {
        ...seen,
        contactPhone: '0123 200',
        seen,
      })
      expect(saved.statusCode, saved.body).toBe(status)
      if (tab === 'stale')
        expect(saved.json()).toEqual({
          code: 'seen-changed',
          messageCode: 'note-changed',
          message:
            'Die Notiz wurde inzwischen geändert. Bitte prüfe die Angaben und versuche es noch einmal.',
        })
      expect(await read()).toMatchObject({
        text: 'Rückruf erbeten. Die Unterlagen kommen per Post.',
        contactPhone: phone,
      })
    },
  )

  it('shows a recorded payment in the case and refuses editing or deleting it through the notes API', async () => {
    const t = await notesApp()
    const caseId = t.newCase('Stromrechnung 2026')
    const documentId = t.letter({ caseId })
    const id = addHistoryEntry(t.sqlite, {
      documentId,
      kind: 'zahlung',
      text: 'Zahlung entfernt: 120,50 € an „Stadtwerke Musterstadt“.',
      event: recordedPayment,
      accountId: t.account.id,
      now: new Date('2026-11-22T11:00:00Z'),
    })
    expect(id).toEqual(expect.any(Number))

    const edit = await t.client.send('PUT', `/api/notes/${id}`, {
      kind: 'notiz',
      text: 'Geänderter Eintrag.',
      occurredAt: '2026-11-22T11:00:00Z',
    })
    const remove = await t.client.send('DELETE', `/api/notes/${id}`)
    expect(edit.statusCode, edit.body).toBe(409)
    expect(remove.statusCode, remove.body).toBe(409)
    expect(edit.json().code).toBe('recorded-entry')
    expect(remove.json().code).toBe('recorded-entry')
    expect((await t.history(`cases/${caseId}`)).entries).toMatchObject([
      {
        letter: { id: documentId },
        kind: 'zahlung',
        text: 'Zahlung entfernt: 120,50 € an „Stadtwerke Musterstadt“.',
        updatedAt: null,
      },
    ])
  })

  it('shows a note of a letter at every letter of its case and at the payment, naming its letter', async () => {
    const t = await notesApp()
    const caseId = t.newCase('Stromrechnung 2026')
    const invoice = t.letter({ caseId, letterDate: '2026-11-01' })
    const reminder = t.letter({
      caseId,
      letterDate: '2026-11-15',
      docType: 'mahnung',
    })
    const other = t.letter({ caseId: t.newCase('Wasser 2026') })
    const paymentId = t.payment(caseId, reminder)

    await t.addNote({
      documentId: invoice,
      kind: 'telefonat',
      text: 'Hotline sagt: Mahnung ist gegenstandslos.',
      contactName: 'Frau Beispiel',
      contactPhone: '0123 456789',
    })

    for (const path of [
      `documents/${invoice}`,
      `documents/${reminder}`,
      `payments/${paymentId}`,
      `cases/${caseId}`,
    ])
      expect(await t.texts(path)).toEqual([
        'Hotline sagt: Mahnung ist gegenstandslos.',
      ])
    expect(await t.texts(`documents/${other}`)).toEqual([])

    const history = await t.history(`documents/${reminder}`)
    expect(history.entries).toEqual([
      {
        id: expect.any(Number),
        letter: {
          id: invoice,
          docType: 'rechnung',
          letterDate: '2026-11-01',
          receivedAt: expect.any(String),
          fileName: 'brief-1.pdf',
          phone: null,
        },
        kind: 'telefonat',
        text: 'Hotline sagt: Mahnung ist gegenstandslos.',
        contactName: 'Frau Beispiel',
        contactPhone: '0123 456789',
        occurredAt: '2026-11-22T11:00:00.000Z',
        createdBy: 'notiz.test',
        updatedAt: null,
        updatedBy: null,
        followUp: null,
        relatedNoteId: null,
        relatedTaskId: null,
        event: null,
      },
    ])
    // New entries can go to any letter of the case, newest first.
    expect(history.letters.map(({ id }) => id)).toEqual([reminder, invoice])
    expect(history.defaultDocumentId).toBe(reminder)
    expect((await t.history(`documents/${invoice}`)).defaultDocumentId).toBe(
      invoice,
    )
    expect((await t.history(`cases/${caseId}`)).defaultDocumentId).toBe(
      reminder,
    )
    expect((await t.history(`payments/${paymentId}`)).defaultDocumentId).toBe(
      reminder,
    )
  })

  it('moves a note with its letter into another case', async () => {
    const t = await notesApp()
    const from = t.newCase('Rechnung 4711')
    const to = t.newCase('Mahnung zu Rechnung 4711')
    const moving = t.letter({ caseId: from })
    const staying = t.letter({ caseId: from })
    const target = t.letter({ caseId: to })
    await t.addNote({ documentId: moving, text: 'Rechnung reklamiert.' })
    await t.addNote({ documentId: staying, text: 'Bleibt im alten Vorgang.' })

    const assigned = await t.client.send(
      'PUT',
      `/api/documents/${moving}/case`,
      { caseId: to },
    )
    expect(assigned.statusCode).toBe(200)

    expect(await t.texts(`documents/${target}`)).toEqual([
      'Rechnung reklamiert.',
    ])
    expect(await t.texts(`cases/${to}`)).toEqual(['Rechnung reklamiert.'])
    expect(await t.texts(`documents/${staying}`)).toEqual([
      'Bleibt im alten Vorgang.',
    ])
    expect(
      t.sqlite
        .prepare('SELECT document_id FROM note ORDER BY id')
        .pluck()
        .all(),
    ).toEqual([moving, staying])
  })

  it('shows the note of a letter without a case in the case it later joins', async () => {
    const t = await notesApp()
    const loose = t.letter()
    const caseId = t.newCase('Kfz-Versicherung')
    const member = t.letter({ caseId })
    await t.addNote({
      documentId: loose,
      text: 'Kündigung per Einschreiben geschickt.',
    })
    expect(await t.texts(`documents/${member}`)).toEqual([])

    await t.client.send('PUT', `/api/documents/${loose}/case`, { caseId })

    expect(await t.texts(`documents/${member}`)).toEqual([
      'Kündigung per Einschreiben geschickt.',
    ])
  })

  it('edits an entry visibly and deletes it', async () => {
    const t = await notesApp()
    const letterId = t.letter({ caseId: t.newCase('Zahnarzt') })
    const id = await t.addNote({
      documentId: letterId,
      text: 'Rechnung an die Versicherung geschickt.',
      occurredAt: '2026-11-20T08:30:00.000Z',
    })
    t.setClock('2026-11-22T12:15:00.000Z')

    const edited = await t.client.send('PUT', `/api/notes/${id}`, {
      kind: 'email',
      text: 'Rechnung per E-Mail an die Versicherung geschickt.',
      contactName: null,
      contactPhone: null,
      occurredAt: '2026-11-20T09:00:00.000Z',
    })
    expect(edited.statusCode).toBe(200)
    const [entry] = (await t.history(`documents/${letterId}`)).entries
    expect(entry).toMatchObject({
      kind: 'email',
      text: 'Rechnung per E-Mail an die Versicherung geschickt.',
      occurredAt: '2026-11-20T09:00:00.000Z',
      updatedAt: '2026-11-22T12:15:00.000Z',
      updatedBy: 'notiz.test',
    })

    const deleted = await t.client.send('DELETE', `/api/notes/${id}`)
    expect(deleted.statusCode).toBe(200)
    expect(await t.texts(`documents/${letterId}`)).toEqual([])
    expect((await t.client.send('DELETE', `/api/notes/${id}`)).statusCode).toBe(
      404,
    )
  })

  it('lists the history newest first by the time it happened, entered afterwards', async () => {
    const t = await notesApp()
    const caseId = t.newCase('Handyvertrag')
    const first = t.letter({ caseId })
    const second = t.letter({ caseId })
    await t.addNote({
      documentId: first,
      text: 'Später eingetragen, aber früher passiert.',
      occurredAt: '2026-11-18T15:00:00.000Z',
    })
    await t.addNote({ documentId: second, text: 'Gerade eben.' })
    await t.addNote({
      documentId: first,
      text: 'Vorgestern.',
      occurredAt: '2026-11-20T10:00:00.000Z',
    })
    expect(await t.texts(`cases/${caseId}`)).toEqual([
      'Gerade eben.',
      'Vorgestern.',
      'Später eingetragen, aber früher passiert.',
    ])
  })

  it('refuses a moment in the future, an empty text and an unknown letter', async () => {
    const t = await notesApp()
    const letterId = t.letter()
    const future = await t.client.send('POST', '/api/notes', {
      documentId: letterId,
      kind: 'notiz',
      text: 'Aus der Zukunft.',
      occurredAt: '2026-11-22T11:30:00.000Z',
    })
    expect(future.statusCode).toBe(400)
    expect(future.json()).toEqual({
      code: 'future-time',
      message: 'Der Zeitpunkt darf nicht in der Zukunft liegen.',
    })
    const empty = await t.client.send('POST', '/api/notes', {
      documentId: letterId,
      kind: 'notiz',
      text: '   ',
    })
    expect(empty.statusCode).toBe(400)
    expect(empty.json().code).toBe('invalid-input')
    const missing = await t.client.send('POST', '/api/notes', {
      documentId: 999,
      kind: 'notiz',
      text: 'Ins Leere.',
    })
    expect(missing.statusCode).toBe(404)
    expect(missing.json()).toEqual({
      code: 'letter-not-found',
      message: 'Der Brief wurde nicht gefunden.',
    })
    expect(t.sqlite.prepare('SELECT count(*) FROM note').pluck().get()).toBe(0)
  })

  it('takes a moment a few minutes ahead (another clock) as now, and refuses more', async () => {
    const t = await notesApp()
    const letterId = t.letter()
    await t.addNote({
      documentId: letterId,
      text: 'Uhr des Handys geht vor.',
      occurredAt: '2026-11-22T11:05:00.000Z',
    })
    expect(
      (await t.history(`documents/${letterId}`)).entries.map(
        ({ occurredAt }) => occurredAt,
      ),
    ).toEqual(['2026-11-22T11:00:00.000Z'])
    const tooFar = await t.client.send('POST', '/api/notes', {
      documentId: letterId,
      kind: 'notiz',
      text: 'Elf Minuten voraus.',
      occurredAt: '2026-11-22T11:11:00.000Z',
    })
    expect(tooFar.statusCode).toBe(400)
    expect(tooFar.json().code).toBe('future-time')
  })

  it('needs a session and the CSRF token', async () => {
    const t = await notesApp()
    const letterId = t.letter()
    const withoutToken = await t.client.send(
      'POST',
      '/api/notes',
      { documentId: letterId, kind: 'notiz', text: 'Fremd.' },
      null,
    )
    expect(withoutToken.statusCode).toBe(403)
    await t.client.send('POST', '/api/auth/logout')
    const signedOut = await t.client.send(
      'GET',
      `/api/documents/${letterId}/history`,
    )
    expect(signedOut.statusCode).toBe(401)
    expect(t.sqlite.prepare('SELECT count(*) FROM note').pluck().get()).toBe(0)
  })
})

describe('phone number of the sender', () => {
  it('suggests the number from the sender directory for a letter, its case and its payment', async () => {
    const t = await notesApp()
    const caseId = t.newCase('Rückruf Stadtwerke', 'Stadtwerke Telefon')
    const letterId = t.letter({ caseId, senderName: 'Stadtwerke Telefon' })
    const paymentId = t.payment(caseId, letterId)
    const other = t.letter({ senderName: 'Ohne Nummer GmbH' })
    t.sqlite
      .prepare("UPDATE sender SET phone = '0800 1234567' WHERE name = ?")
      .run('Stadtwerke Telefon')

    for (const path of [
      `documents/${letterId}`,
      `cases/${caseId}`,
      `payments/${paymentId}`,
    ])
      expect(
        (await t.history(path)).letters.map(({ id, phone }) => ({ id, phone })),
      ).toEqual([{ id: letterId, phone: '0800 1234567' }])
    expect(
      (await t.history(`documents/${other}`)).letters.map(({ phone }) => phone),
    ).toEqual([null])
    // An entry names the number of its own letter too (for editing a call).
    await t.addNote({ documentId: letterId, text: 'Angerufen.' })
    expect(
      (await t.history(`documents/${letterId}`)).entries.map(
        ({ letter }) => letter.phone,
      ),
    ).toEqual(['0800 1234567'])
  })

  it('suggests no number the history would refuse', async () => {
    const t = await notesApp()
    const letterId = t.letter({ senderName: 'Hotline mit Text' })
    t.sqlite
      .prepare(
        "UPDATE sender SET phone = '0800 123 (Mo–Fr 8–18 Uhr)' WHERE name = ?",
      )
      .run('Hotline mit Text')
    expect(
      (await t.history(`documents/${letterId}`)).letters.map(
        ({ phone }) => phone,
      ),
    ).toEqual([null])
  })
})

describe('follow-ups', () => {
  type FollowUpList = {
    items: { id: number }[]
    followUps: {
      noteId: number
      on: string
      overdue: boolean
      text: string
      documentId: number
      caseId: number | null
      caseTitle: string | null
    }[]
    agenda: { type: string; id: number }[]
    summary: { followUpCount: number }
  }
  /**
   * The to-do list as #87 described it. Since #104 follow-ups are tasks
   * with their note; this names them by their note as before, so the
   * expected values below stay those of #87.
   */
  async function todo(t: T, query = ''): Promise<FollowUpList> {
    const response = await t.client.send('GET', `/api/payments${query}`)
    expect(response.statusCode).toBe(200)
    const list = response.json<{
      items: { id: number }[]
      tasks: (Omit<TaskItem, 'note'> & {
        note: NonNullable<TaskItem['note']>
      })[]
      agenda: { type: string; id: number }[]
      summary: { taskCount: number }
    }>()
    const noteOf = new Map(list.tasks.map((task) => [task.id, task.note.id]))
    return {
      items: list.items,
      followUps: list.tasks.map((task) => ({
        noteId: task.note.id,
        kind: task.note.kind,
        text: task.title,
        contactName: task.note.contactName,
        on: task.dueOn!,
        overdue: task.overdue,
        caseId: task.caseId,
        caseTitle: task.caseTitle,
        documentId: task.documentId,
        letterDate: task.letterDate,
        letterDateState: task.letterDateState,
        receivedAt: task.receivedAt,
        occasion: task.occasion,
        sender: task.sender,
      })),
      agenda: list.agenda.map((entry) =>
        entry.type === 'task'
          ? { type: 'followUp', id: noteOf.get(entry.id)! }
          : entry,
      ),
      summary: { followUpCount: list.summary.taskCount },
    }
  }

  it('appears under "Zu erledigen" on its day, not before, and is overdue the day after', async () => {
    const t = await notesApp()
    const caseId = t.newCase('Rückruf Versicherung')
    const letterId = t.letter({ caseId, summary: 'Schadensmeldung Wasserrohr' })
    const id = await t.addNote({
      documentId: letterId,
      kind: 'telefonat',
      text: 'Sachbearbeiter ruft zurück.',
      followUp: { inDays: 3 },
    })
    // 22.11. + 3 days.
    const [entry] = (await t.history(`documents/${letterId}`)).entries
    expect(entry!.followUp).toEqual({
      on: '2026-11-25',
      version: '1:2026-11-22T11:00:00.000Z:2026-11-25:',
      due: false,
      overdue: false,
      doneAt: null,
      doneBy: null,
      notNeeded: false,
    })

    t.setClock('2026-11-24T21:00:00.000Z')
    expect((await todo(t)).followUps).toEqual([])
    expect((await todo(t)).summary.followUpCount).toBe(0)

    t.setClock('2026-11-25T11:00:00.000Z')
    const due = await todo(t)
    expect(due.followUps).toEqual([
      {
        noteId: id,
        kind: 'telefonat',
        text: 'Sachbearbeiter ruft zurück.',
        contactName: null,
        on: '2026-11-25',
        overdue: false,
        caseId,
        caseTitle: 'Rückruf Versicherung',
        documentId: letterId,
        letterDate: '2026-11-01',
        letterDateState: 'gelesen',
        receivedAt: expect.any(String),
        occasion: 'Schadensmeldung Wasserrohr',
        sender: { id: expect.any(Number), name: 'Stadtwerke Muster' },
      },
    ])
    expect(due.summary.followUpCount).toBe(1)
    // "Alle sichtbaren" chooses from the payments only.
    expect(due.items).toEqual([])

    t.setClock('2026-11-26T11:00:00.000Z')
    expect((await todo(t)).followUps.map(({ overdue }) => overdue)).toEqual([
      true,
    ])
  })

  it('shows the letter of the note and the case that letter is in now', async () => {
    const t = await notesApp()
    const letterId = t.letter({ caseId: t.newCase('Alter Vorgang') })
    const newCase = t.newCase('Neuer Vorgang')
    await t.addNote({
      documentId: letterId,
      text: 'Nachhaken.',
      followUp: { on: '2026-11-22' },
    })
    await t.client.send('PUT', `/api/documents/${letterId}/case`, {
      caseId: newCase,
    })
    expect(
      (await todo(t)).followUps.map(({ documentId, caseId, caseTitle }) => ({
        documentId,
        caseId,
        caseTitle,
      })),
    ).toEqual([
      { documentId: letterId, caseId: newCase, caseTitle: 'Neuer Vorgang' },
    ])
  })

  it('records "done" and "moved" in the history', async () => {
    const t = await notesApp()
    const caseId = t.newCase('Kündigung Fitnessstudio')
    const letterId = t.letter({ caseId })
    const id = await t.addNote({
      documentId: letterId,
      kind: 'brief',
      text: 'Kündigung geschickt, Bestätigung abwarten.',
      followUp: { on: '2026-12-01' },
    })
    t.setClock('2026-12-01T11:00:00.000Z')
    const moved = await t.client.send('PUT', `/api/notes/${id}/follow-up`, {
      inDays: 7,
    })
    expect(moved.statusCode).toBe(200)
    expect((await todo(t)).followUps).toEqual([])

    t.setClock('2026-12-08T11:00:00.000Z')
    expect((await todo(t)).followUps.map(({ noteId }) => noteId)).toEqual([id])
    const done = await t.client.send('POST', `/api/notes/${id}/follow-up/done`)
    expect(done.statusCode).toBe(200)
    expect((await todo(t)).followUps).toEqual([])
    // Twice is a conflict, not a second entry.
    expect(
      (await t.client.send('POST', `/api/notes/${id}/follow-up/done`))
        .statusCode,
    ).toBe(409)

    const { entries } = await t.history(`cases/${caseId}`)
    expect(
      entries.map(({ kind, text, relatedNoteId, letter, event }) => ({
        kind,
        text,
        relatedNoteId,
        letter: letter.id,
        event,
      })),
    ).toEqual([
      {
        kind: 'wiedervorlage',
        text: 'Wiedervorlage vom 08.12.2026 erledigt.',
        event: {
          event: 'follow-up-status',
          params: { day: '2026-12-08', status: 'done' },
        },
        relatedNoteId: id,
        letter: letterId,
      },
      {
        kind: 'wiedervorlage',
        text: 'Wiedervorlage vom 01.12.2026 auf den 08.12.2026 verschoben.',
        event: {
          event: 'follow-up-moved',
          params: { from: '2026-12-01', to: '2026-12-08' },
        },
        relatedNoteId: id,
        letter: letterId,
      },
      {
        kind: 'brief',
        text: 'Kündigung geschickt, Bestätigung abwarten.',
        event: null,
        relatedNoteId: null,
        letter: letterId,
      },
    ])
    expect(entries[2]!.followUp).toEqual({
      on: '2026-12-08',
      version: '1:2026-12-08T11:00:00.000Z:2026-12-08:',
      due: false,
      overdue: false,
      doneAt: '2026-12-08T11:00:00.000Z',
      doneBy: 'notiz.test',
      notNeeded: false,
    })
    // Recorded entries stay as they are; they go with their note.
    expect(
      (
        await t.client.send('PUT', `/api/notes/${entries[0]!.id}`, {
          kind: 'notiz',
          text: 'Umgeschrieben.',
          occurredAt: '2026-12-08T10:00:00.000Z',
        })
      ).statusCode,
    ).toBe(409)
    expect(
      (await t.client.send('DELETE', `/api/notes/${entries[0]!.id}`))
        .statusCode,
    ).toBe(409)
    await t.client.send('DELETE', `/api/notes/${id}`)
    expect(await t.texts(`cases/${caseId}`)).toEqual([])
  })

  async function rescheduleFollowUp(on: string) {
    const t = await notesApp()
    const documentId = t.letter()
    t.setClock('2026-12-01T11:00:00.000Z')
    const noteId = await t.addNote({
      documentId,
      text: 'Antwort abwarten.',
      followUp: { on: '2026-12-01' },
    })
    const history = async () =>
      (await t.history(`documents/${documentId}`)).entries
    const followUp = async () =>
      (await history()).find(({ id }) => id === noteId)!.followUp!
    const followUpPath = `/api/notes/${noteId}/follow-up`
    const complete = (seen: { on: string; version: string }) =>
      t.client.send('POST', `${followUpPath}/done`, { seen })
    const before = await followUp()
    expect(before).toMatchObject({ on: '2026-12-01', doneAt: null })
    const seen = { on: before.on, version: before.version }

    t.setClock('2026-12-01T11:01:00.000Z')
    expect((await complete(seen)).statusCode).toBe(200)
    t.setClock('2026-12-01T11:02:00.000Z')
    const rescheduled = await t.client.send('PUT', followUpPath, { on })
    expect(rescheduled.statusCode, rescheduled.body).toBe(200)
    return { t, history, followUp, complete, seen }
  }

  it('keeps the newly scheduled December 15 follow-up open', async () => {
    const { history, followUp, complete, seen } =
      await rescheduleFollowUp('2026-12-15')
    expect(await followUp()).toMatchObject({ on: '2026-12-15', doneAt: null })
    const stale = await complete(seen)
    expect(stale.statusCode, stale.body).toBe(409)
    expect(stale.json().code).toBe('seen-changed')
    expect(stale.json().messageCode).toBe('follow-up-changed')
    expect(stale.json()).toEqual({
      code: 'seen-changed',
      messageCode: 'follow-up-changed',
      message:
        'Die Wiedervorlage wurde inzwischen geändert. Bitte prüfe die Angaben und versuche es noch einmal.',
    })
    expect(await followUp()).toMatchObject({ on: '2026-12-15', doneAt: null })
    expect((await history()).map(({ text }) => text)).not.toContain(
      'Wiedervorlage vom 15.12.2026 erledigt.',
    )
  })

  it('rejects completion from before rescheduling for the same day', async () => {
    const { history, followUp, complete, seen } =
      await rescheduleFollowUp('2026-12-01')
    const stale = await complete(seen)
    expect(stale.statusCode, stale.body).toBe(409)
    expect(await followUp()).toMatchObject({ on: '2026-12-01', doneAt: null })
    expect(
      (await history()).filter(
        ({ text }) => text === 'Wiedervorlage vom 01.12.2026 erledigt.',
      ),
    ).toHaveLength(1)
  })

  it('completes the rescheduled follow-up with the current date and version', async () => {
    const { t, history, followUp, complete } =
      await rescheduleFollowUp('2026-12-15')
    const { on, version } = await followUp()
    t.setClock('2026-12-01T11:03:00.000Z')
    const current = await complete({ on, version })
    expect(current.statusCode, current.body).toBe(200)
    expect(await followUp()).toMatchObject({
      on: '2026-12-15',
      doneAt: '2026-12-01T11:03:00.000Z',
    })
    expect((await history()).map(({ text }) => text)).toContain(
      'Wiedervorlage vom 15.12.2026 erledigt.',
    )
  })

  it('counts the quick choices in calendar days and refuses a day in the past', async () => {
    const t = await notesApp()
    const letterId = t.letter()
    // 31.12. + 1 day is the next year.
    t.setClock('2026-12-31T11:00:00.000Z')
    await t.addNote({
      documentId: letterId,
      text: 'Morgen',
      followUp: { inDays: 1 },
    })
    await t.addNote({
      documentId: letterId,
      text: 'Woche',
      followUp: { inDays: 7 },
    })
    const days = (await t.history(`documents/${letterId}`)).entries.map(
      ({ text, followUp }) => [text, followUp?.on],
    )
    expect(days).toEqual([
      ['Woche', '2027-01-07'],
      ['Morgen', '2027-01-01'],
    ])

    const past = await t.client.send('POST', '/api/notes', {
      documentId: letterId,
      kind: 'notiz',
      text: 'Gestern',
      followUp: { on: '2026-12-30' },
    })
    expect(past.statusCode).toBe(400)
    expect(past.json()).toEqual({
      code: 'follow-up-past',
      message: 'Die Wiedervorlage darf nicht in der Vergangenheit liegen.',
    })
    const odd = await t.client.send('POST', '/api/notes', {
      documentId: letterId,
      kind: 'notiz',
      text: 'Fünf Tage',
      followUp: { inDays: 5 },
    })
    expect(odd.statusCode).toBe(400)
    expect(odd.json().code).toBe('invalid-input')
  })

  it('stands at its day among the payments when sorted by due date, and on top when sorted by letter date', async () => {
    const t = await notesApp()
    t.setClock('2026-12-10T11:00:00.000Z')
    const caseA = t.newCase('A')
    const letterA = t.letter({ caseId: caseA, letterDate: '2026-11-05' })
    const overduePayment = t.payment(caseA, letterA, { dueDate: '2026-12-01' })
    const caseB = t.newCase('B')
    const letterB = t.letter({ caseId: caseB, letterDate: '2026-11-20' })
    const latePayment = t.payment(caseB, letterB, { dueDate: '2026-12-20' })
    const caseC = t.newCase('C')
    const letterC = t.letter({ caseId: caseC, letterDate: '2026-11-25' })
    const todayPayment = t.payment(caseC, letterC, { dueDate: '2026-12-10' })
    // A reminder counts as urgent whatever its due date.
    const caseD = t.newCase('D')
    const letterD = t.letter({ caseId: caseD, letterDate: '2026-11-10' })
    const reminder = t.payment(caseD, letterD, {
      dueDate: '2026-12-30',
      dunningLevel: 1,
    })
    // Created back on 1.12., due on 5.12. (overdue) and on 10.12. (today).
    t.setClock('2026-12-01T11:00:00.000Z')
    const overdueNote = await t.addNote({
      documentId: letterB,
      text: 'Nachhaken',
      followUp: { on: '2026-12-05' },
    })
    const todayNote = await t.addNote({
      documentId: letterA,
      text: 'Antwort abwarten',
      followUp: { on: '2026-12-10' },
    })
    t.setClock('2026-12-10T11:00:00.000Z')

    expect((await todo(t)).agenda).toEqual([
      { type: 'payment', id: overduePayment },
      { type: 'followUp', id: overdueNote },
      { type: 'payment', id: reminder },
      { type: 'payment', id: todayPayment },
      { type: 'followUp', id: todayNote },
      { type: 'payment', id: latePayment },
    ])
    expect((await todo(t, '?sortierung=frist-ab')).agenda).toEqual([
      { type: 'payment', id: reminder },
      { type: 'payment', id: latePayment },
      { type: 'payment', id: todayPayment },
      { type: 'followUp', id: todayNote },
      { type: 'followUp', id: overdueNote },
      { type: 'payment', id: overduePayment },
    ])
    expect((await todo(t, '?sortierung=briefdatum-ab')).agenda).toEqual([
      { type: 'followUp', id: overdueNote },
      { type: 'followUp', id: todayNote },
      { type: 'payment', id: todayPayment },
      { type: 'payment', id: latePayment },
      { type: 'payment', id: reminder },
      { type: 'payment', id: overduePayment },
    ])
    expect((await todo(t, '?sortierung=briefdatum-auf')).agenda).toEqual([
      { type: 'followUp', id: overdueNote },
      { type: 'followUp', id: todayNote },
      { type: 'payment', id: overduePayment },
      { type: 'payment', id: reminder },
      { type: 'payment', id: latePayment },
      { type: 'payment', id: todayPayment },
    ])
    // Selecting "all visible" covers the payments only.
    expect((await todo(t)).items.map(({ id }) => id).sort()).toEqual(
      [overduePayment, latePayment, todayPayment, reminder].sort(),
    )
    // The settled view has no follow-ups.
    const settled = await todo(t, '?ansicht=erledigt')
    expect(settled.followUps).toEqual([])
    expect(settled.summary.followUpCount).toBe(2)
  })

  it('follows the sender and letter date filters', async () => {
    const t = await notesApp()
    const water = t.letter({
      senderName: 'Wasserwerk Beispiel',
      letterDate: '2026-10-01',
    })
    const power = t.letter({
      senderName: 'Stromversorger Beispiel',
      letterDate: '2026-11-15',
    })
    const waterNote = await t.addNote({
      documentId: water,
      text: 'Zählerstand melden',
      followUp: { on: '2026-11-22' },
    })
    const powerNote = await t.addNote({
      documentId: power,
      text: 'Abschlag prüfen',
      followUp: { on: '2026-11-22' },
    })
    expect((await todo(t)).followUps.map(({ noteId }) => noteId)).toEqual([
      waterNote,
      powerNote,
    ])
    const waterSender = t.sqlite
      .prepare("SELECT id FROM sender WHERE name = 'Wasserwerk Beispiel'")
      .pluck()
      .get() as number
    expect(
      (await todo(t, `?absender=${waterSender}`)).followUps.map(
        ({ noteId }) => noteId,
      ),
    ).toEqual([waterNote])
    expect(
      (await todo(t, '?von=2026-11-01')).followUps.map(({ noteId }) => noteId),
    ).toEqual([powerNote])
    // The sender filter offers senders that only have a follow-up.
    const response = await t.client.send('GET', '/api/payments')
    expect(
      response
        .json<{ senders: { name: string }[] }>()
        .senders.map(({ name }) => name),
    ).toEqual(['Stromversorger Beispiel', 'Wasserwerk Beispiel'])
  })
})

describe('search', () => {
  async function found(t: T, query: string) {
    const response = await t.client.send('GET', `/api/documents?${query}`)
    expect(response.statusCode).toBe(200)
    return response
      .json<{ items: { id: number }[] }>()
      .items.map(({ id }) => id)
      .sort((a, b) => a - b)
  }

  it('finds a letter by its own note only, and forgets a deleted note', async () => {
    const t = await notesApp()
    const caseId = t.newCase('Steuerbescheid')
    const first = t.letter({ caseId })
    t.letter({ caseId })
    t.letter()
    const id = await t.addNote({
      documentId: first,
      text: 'Einspruch beim Finanzamt Musterstadt eingelegt.',
    })

    expect(await found(t, 'q=einspruch')).toEqual([first])
    // Word beginnings, like the rest of the search; umlauts and case ignored.
    expect(await found(t, 'q=FINANZ')).toEqual([first])

    await t.client.send('DELETE', `/api/notes/${id}`)
    expect(await found(t, 'q=einspruch')).toEqual([])
    expect(
      t.sqlite
        .prepare(
          'SELECT count(*) FROM note_fts WHERE note_fts MATCH \'"einspruch"*\'',
        )
        .pluck()
        .get(),
    ).toBe(0)
  })

  it('finds a letter when the words are spread over its text and its notes', async () => {
    const t = await notesApp()
    const both = t.letter({ summary: 'Stromrechnung Januar' })
    t.letter({ summary: 'Stromrechnung Februar' })
    const noteOnly = t.letter({ summary: 'Wasserrechnung' })
    await t.addNote({ documentId: both, text: 'Rückruf von Herrn Meier.' })
    await t.addNote({ documentId: noteOnly, text: 'Herr Meier ruft an.' })

    expect(await found(t, 'q=Stromrechnung%20Meier')).toEqual([both])
    expect(await found(t, 'q=Januar%20R%C3%BCckruf')).toEqual([both])
    expect(await found(t, 'q=Meier')).toEqual([both, noteOnly])
  })

  it('leaves no words of a deleted or changed note in the search index', async () => {
    const t = await notesApp()
    const letterId = t.letter()
    const changed = await t.addNote({
      documentId: letterId,
      text: 'Wortmarke Schnabeltierkasten',
    })
    const deleted = await t.addNote({
      documentId: letterId,
      text: 'Wortmarke Erdferkelhaus',
    })
    const inIndex = (word: string) =>
      t.sqlite
        .prepare('SELECT count(*) FROM note_fts_data WHERE instr(block, ?) > 0')
        .pluck()
        .get(Buffer.from(word))
    await t.client.send('PUT', `/api/notes/${changed}`, {
      kind: 'notiz',
      text: 'Wortmarke neu',
      occurredAt: '2026-11-22T10:00:00.000Z',
    })
    // Right after the change, before anything else tidies the index.
    expect(inIndex('schnabeltierkasten')).toBe(0)
    expect(inIndex('erdferkelhaus')).toBe(1)
    await t.client.send('DELETE', `/api/notes/${deleted}`)
    expect(inIndex('erdferkelhaus')).toBe(0)
    expect(await found(t, 'q=wortmarke')).toEqual([letterId])
  })

  it('finds an edited text and no longer the old one', async () => {
    const t = await notesApp()
    const letterId = t.letter()
    const id = await t.addNote({
      documentId: letterId,
      text: 'Zahlung angekündigt.',
    })
    await t.client.send('PUT', `/api/notes/${id}`, {
      kind: 'notiz',
      text: 'Ratenzahlung vereinbart.',
      contactName: null,
      contactPhone: null,
      occurredAt: '2026-11-22T10:00:00.000Z',
    })
    expect(await found(t, 'q=angekündigt')).toEqual([])
    expect(await found(t, 'q=ratenzahlung')).toEqual([letterId])
  })

  it('finds a note of a private letter only with that letter, also in a case with other letters', async () => {
    const t = await notesApp()
    const caseId = t.newCase('Gemischter Vorgang')
    const privateLetter = t.letter({ caseId, source: 'privat' })
    const normal = t.letter({ caseId })
    await t.addNote({
      documentId: privateLetter,
      text: 'Arztbefund beim Hausarzt abgegeben.',
    })

    expect(await found(t, 'q=arztbefund')).toEqual([privateLetter])
    expect(await found(t, 'q=arztbefund&quelle=scan')).toEqual([])
    expect(await found(t, 'q=arztbefund&quelle=privat')).toEqual([
      privateLetter,
    ])
    // The history of the case still shows it at every letter.
    expect(await t.texts(`documents/${normal}`)).toEqual([
      'Arztbefund beim Hausarzt abgegeben.',
    ])
  })

  it('finds the contact and the phone number of a call', async () => {
    const t = await notesApp()
    const letterId = t.letter()
    t.letter()
    await t.addNote({
      documentId: letterId,
      kind: 'telefonat',
      text: 'Ratenplan besprochen.',
      contactName: 'Frau Kranich',
      contactPhone: '0170 5550199',
    })
    expect(await found(t, 'q=kranich')).toEqual([letterId])
    expect(await found(t, 'q=5550199')).toEqual([letterId])
  })

  it('does not search what PostFuchs recorded about a follow-up', async () => {
    const t = await notesApp()
    const letterId = t.letter()
    const id = await t.addNote({
      documentId: letterId,
      text: 'Angebot angefordert.',
      followUp: { on: '2026-11-22' },
    })
    await t.client.send('POST', `/api/notes/${id}/follow-up/done`)
    expect(await t.texts(`documents/${letterId}`)).toEqual([
      'Wiedervorlage vom 22.11.2026 erledigt.',
      'Angebot angefordert.',
    ])
    expect(await found(t, 'q=erledigt')).toEqual([])
    expect(await found(t, 'q=angebot')).toEqual([letterId])
  })

  it('does not find a letter by text from its recorded payment', async () => {
    const t = await notesApp()
    const documentId = t.letter()
    addHistoryEntry(t.sqlite, {
      documentId,
      kind: 'zahlung',
      text: 'Zahlung entfernt: 120,50 € an „Stadtwerke Musterstadt“.',
      event: recordedPayment,
      accountId: t.account.id,
      now: new Date('2026-11-22T11:00:00Z'),
    })
    expect(await t.texts(`documents/${documentId}`)).toEqual([
      'Zahlung entfernt: 120,50 € an „Stadtwerke Musterstadt“.',
    ])
    expect(await found(t, 'q=musterstadt')).toEqual([])
  })

  it('answers control characters and search operators without an error', async () => {
    const t = await notesApp()
    const letterId = t.letter()
    await t.addNote({ documentId: letterId, text: 'Einspruch eingelegt.' })
    expect(await found(t, 'q=einspruch%00')).toEqual([letterId])
    expect(await found(t, 'q=qxz%00vwy')).toEqual([])
    // Operators count as words: "OR" and "text:" occur nowhere.
    expect(await found(t, 'q=einspruch%20OR%20x')).toEqual([])
    expect(await found(t, 'q=text%3Aeinspruch')).toEqual([])
    for (const query of [
      'einspruch OR x',
      'NEAR(einspruch',
      'text:einspruch',
      '"einspruch',
      '-einspruch ^x',
    ])
      expect(
        (
          await t.client.send(
            'GET',
            `/api/documents?q=${encodeURIComponent(query)}`,
          )
        ).statusCode,
      ).toBe(200)
  })

  it('searches many letters with notes without running a search per letter', async () => {
    const t = await notesApp()
    const insertLetter = t.sqlite.prepare(
      `INSERT INTO document (sha256, source, original_file_name, original_path,
         ocr_status, analysis_status, summary)
       VALUES (?, 'scan', 'masse.pdf', ?, 'complete', 'complete', 'Massenbrief')
       RETURNING id`,
    )
    const insertNote = t.sqlite.prepare(
      `INSERT INTO note (document_id, kind, text, occurred_at, created_at)
       VALUES (?, 'notiz', 'Wortstamm Rückruf', '2026-11-20T09:00:00.000Z',
         '2026-11-20T09:00:00.000Z')`,
    )
    t.sqlite.transaction(() => {
      for (let index = 0; index < 6000; index += 1) {
        const id = insertLetter
          .pluck()
          .get((5000 + index).toString(16).padStart(64, '0'), `masse/${index}`)
        insertNote.run(id)
      }
    })()
    const started = performance.now()
    const response = await t.client.send('GET', '/api/documents?q=wort')
    const elapsed = performance.now() - started
    expect(response.json<{ total: number }>().total).toBe(6000)
    // Searched once per word this takes milliseconds; once per letter, as
    // before, it took seconds.
    expect(elapsed).toBeLessThan(3000)
  })

  it('does not put notes into the full text of a letter', async () => {
    const t = await notesApp()
    const letterId = t.letter()
    await t.addNote({ documentId: letterId, text: 'Nur eine Notiz.' })
    expect(
      t.sqlite
        .prepare(
          'SELECT summary, ocr_text AS ocrText FROM document WHERE id = ?',
        )
        .get(letterId),
    ).toEqual({ summary: 'Anlass 1', ocrText: 'Erkannter Text 1' })
    expect(
      t.sqlite
        .prepare(
          'SELECT count(*) FROM document_fts WHERE document_fts MATCH \'"notiz"*\'',
        )
        .pluck()
        .get(),
    ).toBe(0)
  })
})

describe('trash (#81)', () => {
  async function trash(t: T, ids: number[]) {
    const response = await t.client.send('POST', '/api/trash', { ids })
    expect(response.statusCode, response.body).toBe(200)
  }
  async function restore(t: T, ids: number[]) {
    const response = await t.client.send('POST', '/api/trash/restore', { ids })
    expect(response.statusCode, response.body).toBe(200)
  }
  async function purge(t: T, ids: number[]) {
    await trash(t, ids)
    const response = await t.client.send('POST', '/api/trash/purge', {
      ids,
      seenAt: '2026-11-22T11:00:00.000Z',
    })
    expect(response.statusCode, response.body).toBe(200)
  }
  async function dueTexts(t: T) {
    const response = await t.client.send('GET', '/api/payments')
    return response
      .json<{ tasks: { title: string }[] }>()
      .tasks.map(({ title }) => title)
  }
  async function found(t: T, query: string) {
    const response = await t.client.send('GET', `/api/documents?q=${query}`)
    return response
      .json<{ items: { id: number }[] }>()
      .items.map(({ id }) => id)
  }

  it('hides the notes of a letter in the trash everywhere and brings them back on restore', async () => {
    const t = await notesApp()
    const caseId = t.newCase('Papierkorb-Vorgang')
    const goes = t.letter({ caseId })
    const stays = t.letter({ caseId })
    addHistoryEntry(t.sqlite, {
      documentId: goes,
      kind: 'zahlung',
      text: 'Zahlung entfernt: 120,50 € an „Stadtwerke Musterstadt“.',
      event: recordedPayment,
      accountId: t.account.id,
      now: new Date('2026-11-22T11:00:00Z'),
    })
    await t.addNote({
      documentId: goes,
      text: 'Rückruf Gürteltier vereinbart.',
      followUp: { on: '2026-11-22' },
    })
    await t.addNote({ documentId: stays, text: 'Bleibt sichtbar.' })
    expect(await dueTexts(t)).toEqual(['Rückruf Gürteltier vereinbart.'])

    await trash(t, [goes])
    expect(await dueTexts(t)).toEqual([])
    expect(await found(t, 'gürteltier')).toEqual([])
    expect(await t.texts(`documents/${stays}`)).toEqual(['Bleibt sichtbar.'])
    expect(await t.texts(`cases/${caseId}`)).toEqual(['Bleibt sichtbar.'])
    expect(
      (await t.client.send('GET', `/api/documents/${goes}/history`)).statusCode,
    ).toBe(404)
    const refused = await t.client.send('POST', '/api/notes', {
      documentId: goes,
      kind: 'notiz',
      text: 'In den Papierkorb hinein.',
    })
    expect(refused.statusCode).toBe(404)
    expect(refused.json().code).toBe('letter-not-found')

    await restore(t, [goes])
    expect(await dueTexts(t)).toEqual(['Rückruf Gürteltier vereinbart.'])
    expect(await found(t, 'gürteltier')).toEqual([goes])
    // Both at the same moment: the one entered later stands first.
    expect(await t.texts(`documents/${stays}`)).toEqual([
      'Bleibt sichtbar.',
      'Rückruf Gürteltier vereinbart.',
      'Zahlung entfernt: 120,50 € an „Stadtwerke Musterstadt“.',
    ])
  })

  it('deletes the notes with their letter for good, also when a paid payment stays', async () => {
    const t = await notesApp()
    const caseId = t.newCase('Bezahlt')
    const paidLetter = t.letter({ caseId })
    const paymentId = t.payment(caseId, paidLetter)
    t.sqlite
      .prepare(
        "UPDATE payment SET status = 'bezahlt', paid_at = '2026-11-20' WHERE id = ?",
      )
      .run(paymentId)
    await t.addNote({ documentId: paidLetter, text: 'Geht mit dem Brief.' })
    const other = t.letter()
    await t.addNote({ documentId: other, text: 'Bleibt da.' })

    await purge(t, [paidLetter])

    expect(
      t.sqlite.prepare('SELECT text FROM note ORDER BY id').pluck().all(),
    ).toEqual(['Bleibt da.'])
    // The paid payment stays without letter, history or a letter to write to.
    const history = await t.history(`payments/${paymentId}`)
    expect(history.entries).toEqual([])
    expect(history.letters).toEqual([])
    expect(history.defaultDocumentId).toBeNull()
    expect(
      t.sqlite
        .prepare(
          'SELECT count(*) FROM note_fts WHERE note_fts MATCH \'"geht"*\'',
        )
        .pluck()
        .get(),
    ).toBe(0)
  })

  it('erases the history rows and their event values when a letter is purged', async () => {
    const t = await notesApp()
    const caseId = t.newCase('Übungsvorgang')
    const documentId = t.letter({ caseId })
    const paymentId = t.payment(caseId, documentId)
    const deferred = await t.client.send('POST', '/api/payments/defer', {
      ids: [paymentId],
      until: '2026-12-15',
      deadlineCleared: false,
      reason: 'Frage zum Musterbescheid',
    })
    expect(deferred.statusCode).toBe(200)
    const matchingValues = t.sqlite
      .prepare(
        `
      SELECT count(*) FROM note
      WHERE json_extract(event_params, '$.reason') = 'Frage zum Musterbescheid'
    `,
      )
      .pluck()
    expect(matchingValues.get()).toBe(1)

    await purge(t, [documentId])

    expect(
      t.sqlite
        .prepare('SELECT count(*) FROM note WHERE document_id = ?')
        .pluck()
        .get(documentId),
    ).toBe(0)
    expect(matchingValues.get()).toBe(0)
  })

  it('refuses changes to a note hidden by the trash', async () => {
    const t = await notesApp()
    const letterId = t.letter()
    const id = await t.addNote({
      documentId: letterId,
      text: 'Im Papierkorb versteckt.',
      followUp: { on: '2026-11-25' },
    })
    await trash(t, [letterId])
    const attempts = [
      await t.client.send('PUT', `/api/notes/${id}`, {
        kind: 'notiz',
        text: 'Geändert.',
        occurredAt: '2026-11-22T10:00:00.000Z',
      }),
      await t.client.send('PUT', `/api/notes/${id}/follow-up`, { inDays: 1 }),
      await t.client.send('POST', `/api/notes/${id}/follow-up/done`),
      await t.client.send('DELETE', `/api/notes/${id}`),
    ]
    expect(attempts.map(({ statusCode }) => statusCode)).toEqual([
      404, 404, 404, 404,
    ])
    expect(
      t.sqlite
        .prepare(
          `SELECT n.text, t.due_on AS dueOn, t.status, t.deleted_at AS deletedAt
           FROM note n LEFT JOIN task t ON t.note_id = n.id`,
        )
        .all(),
    ).toEqual([
      {
        text: 'Im Papierkorb versteckt.',
        dueOn: '2026-11-25',
        status: 'offen',
        deletedAt: null,
      },
    ])
  })

  it('has the next sweep empty the write-ahead log after a note was deleted', async () => {
    const t = await notesApp()
    const database = openDatabase(t.config.dataDir)
    onTestFinished(() => {
      database.sqlite.close()
    })
    const logger = {
      info() {},
      warn() {},
      error() {},
    } as unknown as FastifyBaseLogger
    const wal = join(t.config.dataDir, 'postfuchs.sqlite-wal')
    const letterId = t.letter()
    const id = await t.addNote({
      documentId: letterId,
      text: 'Heikles Gespräch mit dem Anwalt.',
    })
    // The first sweep after a start empties the log anyway.
    await sweepTrash(
      database,
      t.config.archiveDir,
      new Date('2026-11-22T11:00:00.000Z'),
      logger,
    )
    await t.client.send('DELETE', `/api/notes/${id}`)
    expect(statSync(wal).size).toBeGreaterThan(0)

    await sweepTrash(
      database,
      t.config.archiveDir,
      new Date('2026-11-22T12:00:00.000Z'),
      logger,
    )
    expect(statSync(wal).size).toBe(0)

    // Changing a note asks for the same.
    const changed = await t.addNote({
      documentId: letterId,
      text: 'Noch ein heikles Gespräch.',
    })
    await sweepTrash(
      database,
      t.config.archiveDir,
      new Date('2026-11-22T13:00:00.000Z'),
      logger,
    )
    await t.client.send('PUT', `/api/notes/${changed}`, {
      kind: 'notiz',
      text: 'Entschärft.',
      occurredAt: '2026-11-22T10:00:00.000Z',
    })
    expect(statSync(wal).size).toBeGreaterThan(0)
    await sweepTrash(
      database,
      t.config.archiveDir,
      new Date('2026-11-22T14:00:00.000Z'),
      logger,
    )
    expect(statSync(wal).size).toBe(0)
  })
})
