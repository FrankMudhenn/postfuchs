import type { BackupStatus } from '@postfuchs/shared'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { backupNoticeText, formatDateTime } from './backup'
import { setServerTimeZone } from './calendar'
import { setLanguage } from './i18n'

const status: BackupStatus = {
  enabled: true,
  target: 'ordner',
  folderAvailable: true,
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
  damagedCopies: null,
  nextAttemptAt: null,
  notice: null,
}

beforeEach(async () => {
  setServerTimeZone('Europe/Berlin')
  await setLanguage('de')
})
afterEach(async () => {
  setServerTimeZone('Europe/Berlin')
  await setLanguage('de')
})

it('shows the backup time on the server clock in Berlin and New York', () => {
  const instant = '2026-11-22T23:05:00Z'
  expect(formatDateTime(instant)).toBe('23.11.2026, 00:05')
  setServerTimeZone('America/New_York')
  expect(formatDateTime(instant)).toBe('22.11.2026, 18:05')
})

it.each([
  ['de', 'Ungültiges Datum'],
  ['en', 'Invalid Date'],
] as const)(
  'shows an invalid backup timestamp in %s',
  async (language, expected) => {
    await setLanguage(language)
    expect(formatDateTime('unreadable')).toBe(expected)
  },
)

it.each([
  [
    'host-key-changed',
    'Sicherung angehalten: NAS meldet einen anderen Schlüssel',
  ],
  [
    'certificate-changed',
    'Sicherung angehalten: Das NAS zeigt ein anderes Zertifikat',
  ],
] as const)('shows pending setup alongside %s', (kind, title) => {
  const notice = backupNoticeText({
    ...status,
    enabled: false,
    restorePending: true,
    notice: { kind, lastSuccessAt: null },
  })
  expect(notice?.title).toBe(title)
  expect(notice?.text).toContain(
    'Nach dem Wiederherstellen ist die tägliche Sicherung ausgeschaltet.',
  )
  expect(notice?.text).toContain(
    kind === 'host-key-changed' ? 'anderen Schlüssel' : 'Fingerabdruck',
  )
})

it('explains why old stands stay and how to resume cleanup', () => {
  expect(
    backupNoticeText({
      ...status,
      notice: {
        kind: 'prune-held',
        lastSuccessAt: '2026-12-06T02:00:00Z',
      },
    }),
  ).toEqual({
    title: 'Sicherung: Alte Stände werden nicht aufgeräumt',
    text: 'Auf dem NAS liegt ein Sicherungsstand, dessen Name ein Datum in der Zukunft oder gar kein echtes Datum trägt. Wahrscheinlich ging die Uhr des Servers einmal falsch. Damit nichts Falsches gelöscht wird, räumt PostFuchs alte Stände nicht auf; die Sicherung selbst läuft weiter. Prüfe Datum und Uhrzeit des Servers. Schau dann im Ordner „postfuchs-sicherung/staende“ nach: Die Ordner heißen nach Datum und Uhrzeit in Weltzeit (UTC), etwa „2026-12-06T02-00-00Z“. Ein solcher Ordner kann eine echte Sicherung sein: Briefe, die du seit diesem Stand endgültig gelöscht hast, stehen vielleicht nur noch dort. Brauchst du davon nichts mehr, lösch den Ordner. Die nächste Sicherung räumt dann wieder auf. Die letzte erfolgreiche Sicherung war am 06.12.2026, 03:00.',
  })
})

it('explains that cleanup stopped because a stand was missing from the list', () => {
  const notice = backupNoticeText({
    ...status,
    notice: {
      kind: 'prune-held-listing',
      lastSuccessAt: '2026-12-06T02:00:00Z',
    },
  })
  expect(notice?.title).toBe(
    'Sicherung: Alte Stände wurden diesmal nicht aufgeräumt',
  )
  expect(notice?.text).toContain(
    'Das Sicherungsziel hat die Sicherungsstände während dieser Sicherung nicht verlässlich angezeigt: Ein älterer Stand, der zu Beginn da war, fehlte beim Aufräumen, oder der Ordner der Stände war zu Beginn nicht zu sehen. Damit nichts Falsches gelöscht wird, hat PostFuchs nichts gelöscht. Die Sicherung selbst hat geklappt.',
  )
  expect(notice?.text).toContain(
    'Die letzte erfolgreiche Sicherung war am 06.12.2026, 03:00.',
  )
})

it('asks to check the backup target and retry when its new stand is missing', () => {
  const notice = backupNoticeText({
    ...status,
    notice: {
      kind: 'prune-held-own',
      lastSuccessAt: '2026-12-06T02:00:00Z',
    },
  })
  expect(notice).toEqual({
    title: 'Sicherung: Neuer Stand auf dem Sicherungsziel nicht zu sehen',
    text: 'Der Sicherungsstand, den PostFuchs gerade geschrieben hat, war beim Aufräumen auf dem Sicherungsziel nicht zu sehen. Damit nichts Falsches gelöscht wird, hat PostFuchs nichts gelöscht. Prüfe, ob das Sicherungsziel gut erreichbar ist, und starte die Sicherung noch einmal. Die letzte erfolgreiche Sicherung war am 06.12.2026, 03:00.',
  })
  expect(notice?.text).not.toContain('geklappt')
})
