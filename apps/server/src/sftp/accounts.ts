import type {
  ScannerAccount,
  ScannerAttemptResult,
  ScannerFolder,
  ScannerRefusedOperation,
} from '@postfuchs/shared'
import { eq, sql } from 'drizzle-orm'
import type { openDatabase } from '../database.js'
import { scannerAccounts, scannerSettings } from '../db/schema.js'

type Db = ReturnType<typeof openDatabase>['db']

/** "YYYY-MM-DD HH:MM:SS" (UTC, as stored) to ISO 8601. */
function storedToIso(value: string) {
  return `${value.replace(' ', 'T')}Z`
}

function nowStored(now: Date) {
  return now.toISOString().slice(0, 19).replace('T', ' ')
}

/** Scanner accounts and settings of the SFTP receiver in the database. */
export function createScannerStore(db: Db, now: () => Date = () => new Date()) {
  return {
    list(): ScannerAccount[] {
      return db
        .select()
        .from(scannerAccounts)
        .orderBy(scannerAccounts.username)
        .all()
        .map((row) => ({
          id: row.id,
          username: row.username,
          disabled: row.disabledAt !== null,
          createdAt: storedToIso(row.createdAt),
          lastAttempt:
            row.lastAttemptAt && row.lastAttemptResult
              ? {
                  at: storedToIso(row.lastAttemptAt),
                  result: row.lastAttemptResult,
                  refused: (row.lastAttemptRefused ?? []).slice(0, 20),
                }
              : null,
          lastFile:
            row.lastFileAt && row.lastFileName && row.lastFileFolder
              ? {
                  at: storedToIso(row.lastFileAt),
                  fileName: row.lastFileName,
                  folder: row.lastFileFolder,
                }
              : null,
        }))
    },

    /** For the login only; the hash never leaves the server. */
    findForLogin(username: string) {
      return db
        .select({
          id: scannerAccounts.id,
          passwordHash: scannerAccounts.passwordHash,
          disabled: sql<number>`${scannerAccounts.disabledAt} IS NOT NULL`,
        })
        .from(scannerAccounts)
        .where(eq(scannerAccounts.username, username.toLowerCase()))
        .get()
    },

    /** Undefined if the name is taken. */
    create(username: string, passwordHash: string, createdBy: number) {
      return db
        .insert(scannerAccounts)
        .values({
          username: username.toLowerCase(),
          passwordHash,
          createdByAccountId: createdBy,
        })
        .onConflictDoNothing()
        .returning({ id: scannerAccounts.id })
        .get()
    },

    setPassword(id: number, passwordHash: string) {
      return (
        db
          .update(scannerAccounts)
          .set({ passwordHash })
          .where(eq(scannerAccounts.id, id))
          .run().changes > 0
      )
    },

    setDisabled(id: number, disabled: boolean) {
      return (
        db
          .update(scannerAccounts)
          .set({
            disabledAt: disabled
              ? sql`COALESCE(${scannerAccounts.disabledAt}, ${nowStored(now())})`
              : null,
          })
          .where(eq(scannerAccounts.id, id))
          .run().changes > 0
      )
    },

    remove(id: number) {
      return (
        db.delete(scannerAccounts).where(eq(scannerAccounts.id, id)).run()
          .changes > 0
      )
    },

    recordAttempt(
      id: number,
      result: ScannerAttemptResult,
      refused: readonly ScannerRefusedOperation[],
    ) {
      db.update(scannerAccounts)
        .set({
          lastAttemptAt: nowStored(now()),
          lastAttemptResult: result,
          lastAttemptRefused: refused.slice(0, 20),
        })
        .where(eq(scannerAccounts.id, id))
        .run()
    },

    recordFile(id: number, fileName: string, folder: ScannerFolder) {
      db.update(scannerAccounts)
        .set({
          lastFileAt: nowStored(now()),
          lastFileName: fileName,
          lastFileFolder: folder,
        })
        .where(eq(scannerAccounts.id, id))
        .run()
    },

    legacyAlgorithms() {
      return (
        db
          .select({ legacy: scannerSettings.legacyAlgorithms })
          .from(scannerSettings)
          .where(eq(scannerSettings.id, 1))
          .get()?.legacy ?? false
      )
    },

    setLegacyAlgorithms(legacy: boolean, accountId: number) {
      const values = {
        legacyAlgorithms: legacy,
        updatedAt: nowStored(now()),
        updatedByAccountId: accountId,
      }
      db.insert(scannerSettings)
        .values({ id: 1, ...values })
        .onConflictDoUpdate({ target: scannerSettings.id, set: values })
        .run()
    },
  }
}

export type ScannerStore = ReturnType<typeof createScannerStore>
