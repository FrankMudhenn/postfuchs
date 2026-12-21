import { ablageAccounts } from '../seed/ablage.mjs'
import { expect } from '../support/fixtures'
import { signedInTest } from '../support/signed-in-test'

const test = signedInTest(ablageAccounts, 'Kein Testkonto für diese Ansicht.')

const pages = [
  {
    path: '/',
    title: 'Zu erledigen',
    pending: /^Zahlungen werden geladen …$/u,
  },
  {
    path: '/ablage',
    title: 'Ablage',
    pending: /^(Briefe werden|Das Regal wird) geladen …$/u,
  },
  {
    path: '/absender',
    title: 'Absender',
    pending: /^Absender werden geladen …$/u,
  },
  {
    path: '/vertraege',
    title: 'Verträge und Versicherungen',
    pending: /^Verträge werden geladen …$/u,
  },
  { path: '/fragen', title: 'Fragen an deine Briefe' },
  { path: '/einstellungen', title: 'Einstellungen' },
  {
    path: '/einstellungen/kalender',
    title: 'Kalender',
    ready: 'Kalender einrichten',
  },
  { path: '/einstellungen/scanner', title: 'Scanner', ready: 'Scanner-Konten' },
  {
    path: '/einstellungen/speicher',
    title: 'Speicher und Sicherung',
    ready: 'Sicherung einrichten',
  },
  { path: '/einstellungen/ki', title: 'KI-Anbieter', ready: 'KI-Auswertung' },
  { path: '/einstellungen/konten', title: 'Konten', ready: 'Aktive Konten' },
  {
    path: '/papierkorb',
    title: 'Papierkorb',
    pending: /^Papierkorb wird geladen …$/u,
  },
  {
    path: '/einstellungen/ablage-regeln',
    title: 'Ablage-Regeln',
    pending: /^(Ablage-Regeln werden|Das Regal wird) geladen …$/u,
  },
]

for (const { path, title, pending, ready } of pages) {
  test(`${title} hat eine durchgehende Überschriftenhierarchie`, async ({
    page,
  }) => {
    await page.goto(path)
    const main = page.getByRole('main')
    await expect(
      main.getByRole('heading', { name: title, level: 1, exact: true }),
    ).toBeVisible()
    if (ready)
      await expect(
        main.getByRole('heading', { name: ready, exact: true }),
      ).toBeVisible()
    if (pending) await expect(main.getByText(pending)).toHaveCount(0)

    const { levelOne, nested, skipped } = await page.evaluate(() => {
      const selector = 'h1, h2, h3, h4, h5, h6, [role="heading"]'
      const headings = [...document.querySelectorAll<HTMLElement>(selector)]
      const nested: string[] = []
      const skipped: string[] = []
      let previous = 0
      let levelOne = 0
      for (const heading of headings) {
        const label = heading.textContent.trim().replace(/\s+/gu, ' ')
        const ariaLevel = Number(heading.getAttribute('aria-level'))
        const nativeLevel = /^H[1-6]$/u.test(heading.tagName)
          ? Number(heading.tagName.slice(1))
          : 2
        const level =
          Number.isInteger(ariaLevel) && ariaLevel > 0 ? ariaLevel : nativeLevel
        if (level === 1) levelOne += 1
        if (heading.parentElement?.closest(selector)) nested.push(label)
        if (level > previous + 1)
          skipped.push(`${previous} → ${level}: ${label}`)
        previous = level
      }
      return {
        levelOne,
        nested,
        skipped,
      }
    })
    expect(levelOne, 'Anzahl der Überschriften der Ebene 1').toBe(1)
    expect(nested, 'Verschachtelte Überschriften').toEqual([])
    expect(skipped, 'Übersprungene Überschriftenebenen').toEqual([])
  })
}

// Issue #303: the setting groups show only their heading; how a group saves
// is told by its controls, the note after saving and the leave warning.
const settingGroups = [
  { path: '/einstellungen/scanner', group: 'Neues Scanner-Konto' },
  { path: '/einstellungen/kalender', group: 'Verbindung' },
  { path: '/einstellungen/speicher', group: 'Wohin und Zugangsdaten' },
]

for (const { path, group } of settingGroups) {
  test(`${path}: unter „${group}“ steht kein Hinweis, wie gespeichert wird`, async ({
    page,
  }) => {
    await page.goto(path)
    const main = page.getByRole('main')
    await expect(
      main.getByRole('heading', { name: group, level: 3, exact: true }),
    ).toBeVisible()
    await expect(
      main.getByText(/speichert (beim Anklicken|mit dem Knopf)/u),
    ).toHaveCount(0)
  })
}
