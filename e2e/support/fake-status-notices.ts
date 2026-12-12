import type { Page } from '@playwright/test'

/** Default status replies for tests with a simulated sign-in. */
export async function fakeStatusNotices(page: Page) {
  // Signed-in pages also load the ingestion status for its notice (#17).
  await page.route('**/api/ingestion', (route) =>
    route.fulfill({
      json: {
        working: true,
        lastIngestedAt: null,
        problems: [],
        moreProblems: 0,
        rescannedInTrash: 0,
        legacyFolder: true,
      },
    }),
  )
  // Signed-in pages also load free space and the backup for their notices
  // (#69): plenty of room, no backup set up.
  await page.route('**/api/storage', (route) =>
    route.fulfill({
      json: {
        level: 'ok',
        volumes: [],
        archiveBytes: 0,
        archiveMeasureFailed: false,
        databaseBytes: 0,
        months: [],
        averageMonthlyBytes: null,
        measuredAt: null,
        warnBytes: 5_000_000_000,
        reserveBytes: 1_000_000_000,
      },
    }),
  )
  await page.route('**/api/backup', (route) =>
    route.fulfill({
      json: {
        enabled: false,
        target: null,
        folderAvailable: false,
        sftp: null,
        smb: null,
        webdav: null,
        ftp: null,
        scheduleHour: 3,
        keepDays: 14,
        warnAfterDays: 3,
        running: null,
        lastSuccess: null,
        lastRun: null,
        nextAttemptAt: null,
        damagedCopies: null,
        notice: null,
      },
    }),
  )
  // Signed-in pages also load the calendar connection for its notice
  // (#127): not set up.
  await page.route('**/api/calendar', (route) =>
    route.fulfill({
      json: {
        configured: false,
        enabled: false,
        serverUrl: '',
        username: '',
        hasPassword: false,
        calendarUrl: '',
        calendarName: '',
        allowHomeNetwork: false,
        includePrivate: false,
        kinds: ['termin', 'frist', 'einreichen', 'wiedervorlage'],
        reminderTerminDays: 1,
        reminderFristDays: 3,
        state: 'off',
        error: null,
        errorAt: null,
        lastSuccessAt: null,
        entryCount: 0,
        pendingCount: 0,
        failedCount: 0,
      },
    }),
  )
}
