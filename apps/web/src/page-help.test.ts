// @vitest-environment node

import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { trashRetentionDays } from '@postfuchs/shared'
import { expect, it } from 'vitest'
import { filingRulesPath } from './lib/filing-rules'
import { dialogHelpTopics, findPageHelp, pageHelpKeys } from './lib/page-help'
import de from './locales/de/help.json'
import en from './locales/en/help.json'

const pages = [
  ['/anmelden', '/anmelden', 'signIn', 'Anmelden', 'Sign in'],
  [
    '/einrichten',
    '/einrichten',
    'setup',
    'Erstes Konto anlegen',
    'Create the first account',
  ],
  ['/zu-erledigen', '/zu-erledigen', 'payments', 'Zu erledigen', 'To do'],
  [
    '/zu-erledigen/:id',
    '/zu-erledigen/12',
    'payment',
    'Eine Zahlung',
    'A payment',
  ],
  [
    '/ueberweisungen/:id',
    '/ueberweisungen/5',
    'transfer',
    'Eine Überweisung',
    'A transfer',
  ],
  ['/ablage', '/ablage', 'filing', 'Ablage', 'Archive'],
  ['/ablage/:id', '/ablage/7', 'letter', 'Ein Brief', 'A letter'],
  ['/papierkorb', '/papierkorb', 'trash', 'Papierkorb', 'Bin'],
  ['/teilen', '/teilen', 'share', 'Geteilte Dateien', 'Shared files'],
  [
    '/vertraege',
    '/vertraege',
    'contracts',
    'Verträge und Versicherungen',
    'Contracts and insurance',
  ],
  ['/vertraege/:id', '/vertraege/9', 'contract', 'Ein Vertrag', 'A contract'],
  ['/absender', '/absender', 'senders', 'Absender', 'Senders'],
  ['/absender/:id', '/absender/3', 'sender', 'Ein Absender', 'A sender'],
  [
    '/fragen',
    '/fragen',
    'questions',
    'Fragen an deine Briefe',
    'Questions about your letters',
  ],
  ['/einstellungen', '/einstellungen', 'settings', 'Einstellungen', 'Settings'],
  [
    '/einstellungen/ki',
    '/einstellungen/ki',
    'ai',
    'KI-Anbieter',
    'AI provider',
  ],
  [
    '/einstellungen/scanner',
    '/einstellungen/scanner',
    'scanner',
    'Scanner',
    'Scanner',
  ],
  [
    '/einstellungen/speicher',
    '/einstellungen/speicher',
    'storage',
    'Speicher und Sicherung',
    'Storage and backup',
  ],
  [
    '/einstellungen/ablage-regeln',
    '/einstellungen/ablage-regeln',
    'filingRules',
    'Ablage-Regeln',
    'Filing rules',
  ],
  [
    '/einstellungen/kalender',
    '/einstellungen/kalender',
    'calendar',
    'Kalender',
    'Calendar',
  ],
  [
    '/einstellungen/konten',
    '/einstellungen/konten',
    'accounts',
    'Konten',
    'Accounts',
  ],
  [
    '/einstellungen/status',
    '/einstellungen/status',
    'status',
    'Systemstatus',
    'System status',
  ],
  [
    '/einstellungen/ueber',
    '/einstellungen/ueber',
    'about',
    'Über PostFuchs',
    'About PostFuchs',
  ],
  ['*', '/gibt-es-nicht', 'notFound', 'Seite nicht gefunden', 'Page not found'],
] as const

const dialogs = [
  ['assign', 'components/letter-assignment-dialog.tsx'],
  ['caseAssign', 'components/case-assign-dialog.tsx'],
  ['settle', 'components/settle-dialog.tsx'],
  ['defer', 'components/defer-dialog.tsx'],
  ['filingRule', 'components/filing-rule-dialog.tsx'],
  ['photos', 'components/photo-upload.tsx'],
  ['transferWithoutLetter', 'pages/sender.tsx'],
  ['senderMerge', 'pages/sender.tsx'],
  ['contractMerge', 'pages/contract.tsx'],
  ['transferUndo', 'pages/transfer.tsx'],
] as const

const redirects = [
  '/',
  '/status',
  '/scanner',
  '/speicher',
  '/konten',
  '/ablage/regal',
]

it('lists every route in app.tsx as a page or a redirect', () => {
  const source = ts.createSourceFile(
    'app.tsx',
    readFileSync(new URL('./app.tsx', import.meta.url), 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  )

  const paths = new Set<string>()
  const routePathExpressions: string[] = []
  function visit(node: ts.Node, parentPath: string): void {
    let path = parentPath
    const tag = ts.isJsxElement(node)
      ? node.openingElement
      : ts.isJsxSelfClosingElement(node)
        ? node
        : undefined
    if (tag?.tagName.getText(source) === 'Route') {
      const attributes = tag.attributes.properties.filter(ts.isJsxAttribute)
      const pathAttribute = attributes.find(
        ({ name }) => name.getText(source) === 'path',
      )

      if (pathAttribute) {
        const { initializer } = pathAttribute
        let segment: string
        if (initializer && ts.isStringLiteral(initializer)) {
          segment = initializer.text
        } else if (
          initializer &&
          ts.isJsxExpression(initializer) &&
          initializer.expression
        ) {
          const expression = initializer.expression.getText(source)
          expect(expression).toBe('filingRulesPath')
          routePathExpressions.push(expression)
          segment = '/einstellungen/ablage-regeln'
        } else {
          throw new Error(`Missing route path in ${tag.getText(source)}`)
        }

        path =
          segment.startsWith('/') || (segment === '*' && parentPath === '/')
            ? segment
            : `${parentPath.replace(/\/$/u, '')}/${segment}`
        paths.add(path)
      } else if (
        attributes.some(({ name }) => name.getText(source) === 'index')
      ) {
        paths.add(path)
      }
    }

    ts.forEachChild(node, (child) => visit(child, path))
  }

  visit(source, '/')
  expect(routePathExpressions).toEqual(['filingRulesPath'])
  // The route takes its path from this constant; the guard above assumes it.
  expect(filingRulesPath).toBe('/einstellungen/ablage-regeln')
  expect([...paths].sort()).toEqual(
    [...pages.map(([pattern]) => pattern), ...redirects].sort(),
  )
})

it('has exactly the listed page patterns and translated page keys', () => {
  expect(Object.keys(pageHelpKeys).sort()).toEqual(
    pages.map(([pattern]) => pattern).sort(),
  )
  const keys = pages.map(([, , key]) => key).sort()
  expect(Object.keys(de.pages).sort()).toEqual(keys)
  expect(Object.keys(en.pages).sort()).toEqual(keys)
})

it.each(pages)(
  'finds the complete help for %s at %s',
  (_, pathname, key, germanTitle, englishTitle) => {
    expect(findPageHelp(pathname)).toBe(key)
    expect(de.pages[key].title).toBe(germanTitle)
    expect(en.pages[key].title).toBe(englishTitle)
    const translations: {
      intro: string
      actions: string[]
      notes?: string[]
    }[] = [de.pages[key], en.pages[key]]
    for (const help of translations) {
      expect(help.intro.trim()).not.toBe('')
      expect(help.actions.length).toBeGreaterThanOrEqual(2)
      expect(help.actions.length).toBeLessThanOrEqual(6)
      expect(help.notes?.length ?? 0).toBeLessThanOrEqual(2)
    }
  },
)

it('does not match a page pattern against a longer address', () => {
  expect(findPageHelp('/ablage/7/unbekannt')).toBe('notFound')
  expect(findPageHelp('/einstellungen/unbekannt')).toBe('notFound')
})

it('has texts for exactly the listed dialog help topics', () => {
  const topics = dialogs.map(([topic]) => topic)
  expect(dialogHelpTopics).toEqual(topics)
  expect(Object.keys(de.dialogs).sort()).toEqual([...topics].sort())
  expect(Object.keys(en.dialogs).sort()).toEqual([...topics].sort())
})

it('renders dialog help exactly once per topic in the designated file', () => {
  const root = fileURLToPath(new URL('./', import.meta.url))
  const locations: [string, string][] = []
  for (const file of readdirSync(root, {
    withFileTypes: true,
    recursive: true,
  })) {
    if (
      !file.isFile() ||
      !/\.tsx?$/u.test(file.name) ||
      /\.test\.tsx?$/u.test(file.name)
    )
      continue
    const path = join(file.parentPath, file.name)
    const source = readFileSync(path, 'utf8')
    for (const [, topic] of source.matchAll(
      /<DialogHelp\s+topic="([^"]+)"\s*\/>/gu,
    ))
      locations.push([topic!, relative(root, path)])
  }
  expect(locations.sort()).toEqual([...dialogs].sort())
})

it('uses the approved German wording for actions and notes', () => {
  expect(de.pages.signIn.actions).toContain(
    'Danach geht es dort weiter, wo du hinwolltest.',
  )
  expect(de.pages.payments.notes[0]).toMatch(
    /^PostFuchs überweist nie selbst Geld und hakt nichts von selbst ab\./u,
  )
  expect(de.pages.transfer.actions).toContain(
    'Mit „Entnehmen“ eine Zahlung wieder herausnehmen. Sie gilt dann nicht mehr als bezahlt.',
  )
  expect(de.pages.filing.notes).toContain(
    'Was du als „Privat“ ablegst, geht nie an einen KI-Anbieter.',
  )
  expect(de.pages.letter.notes[0]).toMatch(
    /^Das Original bleibt immer unverändert\./u,
  )
  expect(de.pages.trash.notes).toContain(
    'Bezahlte Zahlungen bleiben auch nach dem endgültigen Löschen in PostFuchs erhalten.',
  )
  expect(de.pages.contract.notes).toContain(
    'Weitere Briefe ordnest du am Brief selbst zu, mit „Vertrag zuordnen …“.',
  )
  expect(de.pages.sender.actions).toContain(
    'Eine Zahlung ohne Brief festhalten: „Überweisung ohne Brief eintragen“.',
  )
  expect(de.pages.settings.actions).toContain(
    'Das Farbschema wählen: „Hell“, „Dunkel“ oder „Wie das Gerät“.',
  )
  expect(de.pages.calendar.notes).toContain(
    'Aufgaben zu privaten Briefen kommen nur in den Kalender, wenn du das ausdrücklich erlaubst.',
  )
})

it('uses the approved English wording for actions and notes', () => {
  expect(en.pages.signIn.actions).toContain(
    'You then go on to the page you wanted.',
  )
  expect(en.pages.payments.notes[0]).toMatch(
    /^PostFuchs never transfers money itself and never ticks anything off on its own\./u,
  )
  expect(en.pages.transfer.actions).toContain(
    'Use “Remove payment” to take a payment out again. It then no longer counts as paid.',
  )
  expect(en.pages.filing.notes).toContain(
    'Letters you file as “Private” are never sent to an AI provider.',
  )
  expect(en.pages.letter.notes[0]).toMatch(
    /^The original always stays unchanged\./u,
  )
  expect(en.pages.trash.notes).toContain(
    'Paid payments stay in PostFuchs even after the letter is deleted permanently.',
  )
  expect(en.pages.contract.notes).toContain(
    'To assign more letters, use “Assign contract …” on the letter itself.',
  )
  expect(en.pages.sender.actions).toContain(
    'Record a payment without a letter: “Record a transfer without a letter”.',
  )
  expect(en.pages.settings.actions).toContain(
    'Choose the colour scheme: “Light”, “Dark” or “Same as device”.',
  )
  expect(en.pages.calendar.notes).toContain(
    'Tasks from private letters go into the calendar only if you expressly allow it.',
  )
})

// The trash text names the retention period in words. If the period changes,
// this test fails so the help text gets updated with it.
it('names the current retention period of the trash in both languages', () => {
  expect(trashRetentionDays).toBe(30)
  expect(de.pages.trash.notes[0]).toContain('30 Tagen')
  expect(en.pages.trash.notes[0]).toContain('30 days')
})
