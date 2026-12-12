import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import type { DocumentDetail, SessionResponse } from '@postfuchs/shared'
import { ablageAccounts } from '../seed/ablage.mjs'
import { taskSenders } from '../seed/aufgaben.mjs'
import { expect, test as base } from '../support/fixtures'
import { filingRows, filterFilingBySender } from '../support/filing'
import { expectNoHorizontalOverflow, signIn } from '../support/session'

const test = base.extend<{ senders: ReturnType<typeof taskSenders> }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright needs the pattern.
  senders: async ({}, use, { project, retry }) =>
    use(taskSenders(project.name, retry)),
})

test.beforeEach(async ({ page }, { project }) => {
  const account = ablageAccounts[project.name]
  if (!account) throw new Error('Kein Ablage-Testkonto für diese Ansicht.')
  await signIn(page, account)
})

const filing = (page: Page) => page.getByRole('region', { name: 'Briefe' })
const agenda = (page: Page) => page.getByRole('region', { name: 'Zahlungen' })
const letterTasks = (page: Page) =>
  page.getByRole('region', { name: 'Aufgaben' })
const showInAgenda = 'In „Zu erledigen“ zeigen'

function agendaTask(page: Page, title: string, sender: string) {
  return agenda(page)
    .getByRole('listitem', { name: title, exact: true })
    .filter({
      hasText: sender,
    })
}

async function filterSender(page: Page, sender: string) {
  await page
    .getByRole('combobox', { name: 'Absender', exact: true })
    .selectOption({
      label: sender,
    })
  await expect(page).toHaveURL(/absender=\d+/u)
}

async function openLetter(page: Page, sender: string, subject: string) {
  await page.goto('/ablage')
  await filterFilingBySender(page, sender)
  const row = filing(page)
    .getByRole('listitem')
    .filter({
      has: page.getByText(subject, { exact: true }),
    })
  await row.getByRole('link', { name: sender, exact: true }).click()
  await expect(page).toHaveURL(/\/ablage\/\d+$/u)
}

test('Lädt den Ablesetermin als Kalenderdatei herunter', async ({
  page,
  senders,
}) => {
  await page.goto('/zu-erledigen')
  const task = agendaTask(page, 'Zähler ablesen lassen', senders.filing)
  await expect(task).toHaveAttribute('id', /^aufgabe-\d+$/u)
  const taskId = (await task.getAttribute('id'))?.match(/^aufgabe-(\d+)$/u)?.[1]
  if (!taskId) throw new Error('Die Aufgabe hat keine Nummer.')
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    task
      .getByRole('link', {
        name: 'In Kalender übernehmen: Zähler ablesen lassen',
      })
      .click(),
  ])
  expect(download.suggestedFilename()).toBe(`postfuchs-aufgabe-${taskId}.ics`)
  const lines = (await readFile(await download.path(), 'utf8')).split('\r\n')
  expect(lines).toContain('BEGIN:VCALENDAR')
  expect(lines).toContain('SUMMARY:Termin: Zähler ablesen lassen')
  const uid = lines.find((line) => line.startsWith('UID:'))
  expect(uid).toMatch(/^UID:task-\d+-[0-9a-f]{16}@postfuchs$/u)
  expect(uid?.split('-')[1]).toBe(taskId)
})

test('Bei einem privaten Brief steht am Kalender-Knopf ein ruhiger Hinweis (#151)', async ({
  page,
  senders,
}) => {
  await page.goto('/zu-erledigen')
  const hint =
    'Dieser Brief ist privat. Wenn du die Aufgabe in einen Kalender im Internet übernimmst, liegen dort nur ihre Art, ihr Titel und wann sie fällig ist, ohne Absender, Briefdatum und Ort.'
  const privateTask = agendaTask(
    page,
    'Vorsorgetermin wahrnehmen',
    senders.privateMail,
  )
  await expect(privateTask.getByText(hint, { exact: true })).toBeVisible()
  await expect(
    privateTask.getByRole('link', {
      name: 'In Kalender übernehmen: Vorsorgetermin wahrnehmen',
    }),
  ).toBeVisible()
  // A scanned letter's task has the link without the hint.
  const scannedTask = agendaTask(page, 'Zähler ablesen lassen', senders.filing)
  await expect(
    scannedTask.getByRole('link', {
      name: 'In Kalender übernehmen: Zähler ablesen lassen',
    }),
  ).toBeVisible()
  await expect(scannedTask.getByText(hint, { exact: true })).toHaveCount(0)
  await expectNoHorizontalOverflow(page)
})

test('Erkannte Frist, Dublette und Erledigung im Verlauf', async ({
  page,
  senders,
}) => {
  await page.goto('/zu-erledigen')
  const deadline = agendaTask(page, 'Widerspruch einlegen', senders.notice)
  await expect(deadline.getByText('Frist', { exact: true })).toBeVisible()
  await expect(deadline.getByText('von PostFuchs erkannt')).toBeVisible()
  await expect(deadline.getByText('Datum unsicher')).toBeVisible()
  await expect(deadline.getByText('überfällig', { exact: true })).toBeVisible()

  const duplicate = agendaTask(page, 'Nachweis abgeben', senders.filing)
  await expect(duplicate).toHaveCount(1)
  await expect(
    duplicate.getByRole('link', {
      name: 'Auch im Brief vom 14.06.2024',
    }),
  ).toBeVisible()

  await deadline
    .getByRole('button', { name: 'Erledigt: Widerspruch einlegen' })
    .click()
  await expect(deadline).toHaveCount(0)
  await openLetter(page, senders.notice, 'Bescheid Grundsteuer')
  const done = letterTasks(page).getByRole('listitem', {
    name: 'Widerspruch einlegen',
  })
  await expect(done.getByText(/^Erledigt am \d\d\.\d\d\.\d{4}$/u)).toBeVisible()
  const entry = page
    .getByRole('region', { name: 'Verlauf' })
    .getByRole('listitem', { name: /^Aufgabe vom /u })
  await expect(
    entry.getByText(
      /^Frist „Widerspruch einlegen“ \(\d\d\.\d\d\.\d{4}\) erledigt\.$/u,
    ),
  ).toBeVisible()
  await expect(entry.getByRole('button')).toHaveCount(0)
})

test('Eigene Aufgabe anlegen und in „Zu erledigen“ im Sichtbereich zeigen', async ({
  page,
  senders,
}) => {
  await openLetter(page, senders.manual, 'Infobrief für eigene Aufgaben')
  await expect(letterTasks(page).getByRole('listitem')).toHaveCount(0)
  await letterTasks(page)
    .getByRole('button', { name: 'Aufgabe anlegen' })
    .click()
  const dialog = page.getByRole('dialog', { name: 'Aufgabe anlegen' })
  await dialog
    .getByRole('combobox', { name: 'Art' })
    .selectOption({ label: 'Entscheiden' })
  await dialog.getByLabel('Titel').fill('Ableseprotokoll prüfen')
  await dialog.getByRole('button', { name: 'Aufgabe anlegen' }).click()

  const task = letterTasks(page).getByRole('listitem', {
    name: 'Ableseprotokoll prüfen',
  })
  await expect(task.getByText('Offen', { exact: true })).toBeVisible()
  await task.getByRole('link', { name: showInAgenda }).click()
  await expect(page).toHaveURL(/\/zu-erledigen#aufgabe-\d+$/u)
  const row = agendaTask(page, 'Ableseprotokoll prüfen', senders.manual)
  await expect(row).toHaveAttribute('id', /^aufgabe-\d+$/u)
  await expect(row.getByText('Entscheiden', { exact: true })).toBeVisible()
  await expect(row).toBeFocused()
  await expect(row).toBeInViewport({ ratio: 0.5 })
})

test('Ablage filtert offene Aufgaben und verlinkt bei der Erinnerung den früheren Brief', async ({
  page,
  senders,
}) => {
  await page.goto('/ablage')
  await filterFilingBySender(page, senders.filing)
  await expect(
    filing(page).getByText('5 Briefe', { exact: true }),
  ).toBeVisible()
  const rows = filingRows(page)
  const invoice = rows.filter({ hasText: 'Gebührenbrief mit Frist' })
  await expect(
    invoice.getByRole('link', { name: /^Zahlung offen:/u }),
  ).toBeVisible()
  await expect(
    invoice.getByRole('link', { name: /^Aufgabe offen:/u }),
  ).toHaveCount(0)

  await page
    .getByRole('combobox', { name: 'Aufgaben', exact: true })
    .selectOption({
      label: 'mit offener Aufgabe',
    })
  await expect(page).toHaveURL(/[?&]aufgabe=offen(?:&|$)/u)
  await expect(
    filing(page).getByText('4 Briefe', { exact: true }),
  ).toBeVisible()
  await expect(rows).toHaveCount(4)
  await expect(rows.filter({ hasText: 'Mitteilung zur Kenntnis' })).toHaveCount(
    0,
  )
  await expect(
    rows.getByRole('link', { name: /^Aufgabe offen:/u }),
  ).toHaveCount(3)

  const reminder = rows.filter({ hasText: 'Erinnerung an den Nachweis' })
  await reminder.getByRole('link', { name: /^Aufgabe offen:/u }).click()
  await expect(page).toHaveURL(/\/ablage\/\d+#aufgabe-\d+$/u)
  await expect(page.getByRole('textbox', { name: 'Kurzfassung' })).toHaveValue(
    'Schreiben zum Nachweis',
  )
  const task = letterTasks(page).getByRole('listitem', {
    name: 'Nachweis abgeben',
  })
  await expect(
    task.getByRole('link', { name: 'Auch im Brief vom 14.06.2024' }),
  ).toBeVisible()
  await expect(task).toBeInViewport({ ratio: 0.5 })
})

test.describe('Aufgabenbearbeitung mit älterem Stand', () => {
  // The expected save request returns HTTP 409.
  test.use({ failOnPageErrors: false })

  test('Eine ältere Aufgabenbearbeitung überschreibt keine korrigierte Frist', async ({
    page,
    senders,
  }) => {
    await openLetter(page, senders.filing, 'Gebührenbrief mit Frist')
    const documentId = new URL(page.url()).pathname.split('/').pop()!
    const detailPath = `/api/documents/${documentId}`
    const detailResponse = await page.request.get(detailPath)
    expect(detailResponse.status()).toBe(200)
    const detail: DocumentDetail = await detailResponse.json()
    const task = detail.tasks.find(
      ({ title }) => title === 'Gebührenbescheid prüfen',
    )!
    const sessionResponse = await page.request.get('/api/auth/session')
    expect(sessionResponse.status()).toBe(200)
    const session: SessionResponse = await sessionResponse.json()
    const taskPath = `/api/tasks/${task.id}`
    const setDeadline = (dueOn: string) =>
      page.request.put(taskPath, {
        headers: {
          'x-csrf-token': session.csrfToken,
          // Every write names the account of the page (#209).
          'x-postfuchs-account': String(session.account!.id),
        },
        data: { kind: 'frist', title: 'Gebührenbescheid prüfen', dueOn },
      })
    expect((await setDeadline('2026-12-10')).status()).toBe(200)
    await page.reload()
    const row = letterTasks(page).getByRole('listitem', {
      name: 'Gebührenbescheid prüfen',
    })
    await row.getByRole('button', { name: 'Bearbeiten', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Aufgabe bearbeiten' })
    await expect(dialog.getByLabel('Datum')).toHaveValue('10.12.2026')
    await dialog.getByLabel('Titel').fill('Gebührenbescheid beantworten')
    expect((await setDeadline('2026-12-05')).status()).toBe(200)

    const [saveResponse] = await Promise.all([
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === taskPath &&
          response.request().method() === 'PUT',
      ),
      dialog.getByRole('button', { name: 'Änderung speichern' }).click(),
    ])
    expect(saveResponse.status()).toBe(409)
    await expect(dialog).toHaveCount(0)
    await expect(
      letterTasks(page)
        .getByRole('alert')
        .getByText(
          'Die Aufgabe wurde inzwischen geändert. Bitte prüfe die Angaben und versuche es noch einmal.',
          { exact: true },
        ),
    ).toBeVisible()
    await expect(row.getByText(/05\.12\.2026$/u)).toBeVisible()
    const latestResponse = await page.request.get(detailPath)
    expect(latestResponse.status()).toBe(200)
    const latest: DocumentDetail = await latestResponse.json()
    expect(latest.tasks).toContainEqual(
      expect.objectContaining({
        id: task.id,
        title: 'Gebührenbescheid prüfen',
        dueOn: '2026-12-05',
      }),
    )
  })
})

test('Eine Aufgabe aus dem Altbestand lässt sich öffnen', async ({
  page,
  senders,
}) => {
  await page.goto('/zu-erledigen')
  await expect(agenda(page).getByRole('list')).toBeVisible()
  const row = agendaTask(page, 'Leitungsplan prüfen', senders.manual)
  await expect(row).toHaveCount(0)

  await openLetter(page, senders.manual, 'Alter Bescheid zur Musterleitung')
  const task = letterTasks(page).getByRole('listitem', {
    name: 'Leitungsplan prüfen',
  })
  await expect(task.getByText('Altbestand', { exact: true })).toBeVisible()
  await task.getByRole('button', { name: 'Öffnen', exact: true }).click()
  await expect(task.getByText('Offen', { exact: true })).toBeVisible()
  await task.getByRole('link', { name: showInAgenda }).click()
  await expect(page).toHaveURL(/\/zu-erledigen#aufgabe-\d+$/u)
  await expect(row.getByText('Frist', { exact: true })).toBeVisible()
})

test('Aufgabenübersicht, Ablage, Brief und Dialog passen auf einen schmalen Bildschirm', async ({
  page,
  senders,
}) => {
  await page.setViewportSize({ width: 360, height: 780 })
  await page.goto('/zu-erledigen')
  await filterSender(page, senders.filing)
  const appointment = agendaTask(page, 'Zähler ablesen lassen', senders.filing)
  await expect(appointment.getByText('10:30 Uhr')).toBeVisible()
  await expect(
    appointment.getByText('Hausanschlussraum im Musterhof'),
  ).toBeVisible()
  await page
    .getByRole('checkbox', { name: 'Alle sichtbaren auswählen' })
    .check()
  await expect(
    page
      .getByRole('group', { name: 'Auswahl' })
      .getByText('1 Zahlung ausgewählt, 24,50 €'),
  ).toBeVisible()
  await expectNoHorizontalOverflow(page)

  await page.goto('/ablage')
  await filterFilingBySender(page, senders.filing)
  // Every view has this letter; until the filtered list is shown, only the
  // sender's name tells this view's copy apart (#250).
  const row = filing(page)
    .getByRole('listitem')
    .filter({ hasText: 'Einladung Ablesetermin' })
    .filter({
      has: page.getByRole('link', { name: senders.filing, exact: true }),
    })
  const badge = row.getByRole('link', { name: /^Aufgabe offen:/u })
  await expect(badge).toBeVisible()
  await expectNoHorizontalOverflow(page)
  await badge.click()
  const task = letterTasks(page).getByRole('listitem', {
    name: 'Zähler ablesen lassen',
  })
  await expect(task).toBeVisible()
  await expectNoHorizontalOverflow(page)

  await task.getByRole('button', { name: 'Bearbeiten', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Aufgabe bearbeiten' })
  await expect(dialog.getByLabel('Ort', { exact: true })).toHaveValue(
    'Hausanschlussraum im Musterhof',
  )
  await expect(dialog.getByLabel('Uhrzeit')).toHaveValue('10:30')
  await expectNoHorizontalOverflow(page)
})
