import type { AiSettings } from '@postfuchs/shared'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import i18n from 'i18next'
import { createContext, useContext } from 'react'
import { aiSettingsOptions } from '@/lib/ai-settings'
import { backupNoticeText, backupOptions, storageOptions } from '@/lib/backup'
import { calendarOptions, hasCalendarWarning } from '@/lib/calendar-sync'
import { formatLocale } from '@/lib/i18n'
import { ingestionOptions } from '@/lib/ingestion'
import { statusOptions } from '@/lib/status'

/** The settings sections that can carry a notice. */
export type WarningSection =
  'ki' | 'scanner' | 'speicher' | 'kalender' | 'status'

/** Whether the AI notice above every page shows (see AnalysisBanner). */
function hasAnalysisWarning(settings: AiSettings) {
  return (
    !settings.analysisReady ||
    Boolean(settings.analysisHold) ||
    Boolean(settings.keyProblem)
  )
}

/**
 * Which settings sections have a notice, including those shown only in
 * settings, for the dot at the gear and the marks in the overview (#129).
 */
export function useSettingsWarningsQuery(): WarningSection[] {
  const client = useQueryClient()
  const settings = useQuery(aiSettingsOptions(client))
  const ingestion = useQuery(ingestionOptions(client))
  const storage = useQuery(storageOptions(client))
  const backup = useQuery(backupOptions(client))
  const calendar = useQuery(calendarOptions(client))
  const status = useQuery(statusOptions(client))
  const sections: WarningSection[] = []
  if (settings.data && hasAnalysisWarning(settings.data)) sections.push('ki')
  // A full drive stops the inbox, but the remedy is under storage.
  const problems = ingestion.data?.problems ?? []
  const noRoom = problems.some(({ kind }) => noRoomKinds.has(kind))
  if (
    ingestion.isError ||
    problems.some(({ kind }) => !noRoomKinds.has(kind)) ||
    (ingestion.data?.moreProblems ?? 0) > 0
  )
    sections.push('scanner')
  if (
    noRoom ||
    (storage.data && storage.data.level !== 'ok') ||
    (backup.data && backupNoticeText(backup.data)) ||
    (backup.data?.damagedCopies?.remaining ?? 0) > 0 ||
    (backup.data?.damagedCopies?.repaired ?? 0) > 0
  )
    sections.push('speicher')
  if (hasCalendarWarning(calendar.data)) sections.push('kalender')
  // Forwarded headers from an untrusted address (#132), explained on the
  // system status page.
  if ((status.data?.untrustedForwarding ?? 0) > 0) sections.push('status')
  return sections
}

const noRoomKinds: ReadonlySet<string> = new Set([
  'archive-no-room',
  'scanner-disk-full',
])

/**
 * The notices, worked out once by the signed-in layout: a second set of
 * queries mounting later would refetch a failed one and briefly hide its
 * notice while it is pending again.
 */
export const SettingsWarningsContext = createContext<WarningSection[]>([])

export function useSettingsWarnings() {
  return useContext(SettingsWarningsContext)
}

/** Includes warnings and the update notice in the navigation link's name. */
export function settingsLabel(count: number, update: boolean) {
  let settings = i18n.t('navigation.settings')
  if (count > 0) {
    const notice = i18n.t('navigation.settingsNotices', {
      count,
      locale: formatLocale(),
    })
    settings = i18n.t('navigation.settingsLabel', { settings, notice })
  }
  if (update)
    settings = i18n.t('navigation.settingsLabel', {
      settings,
      notice: i18n.t('navigation.settingsUpdate'),
    })
  return settings
}
