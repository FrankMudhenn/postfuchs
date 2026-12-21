import type { Account } from '@postfuchs/shared'
import { and, eq, isNull, ne, sql } from 'drizzle-orm'
import type { openDatabase } from '../database.js'
import { questionHistory, sessions, userAccounts } from '../db/schema.js'

export type Database = ReturnType<typeof openDatabase>
type Db = Database['db']

const active = isNull(userAccounts.deletedAt)
const accountColumns = {
  id: userAccounts.id,
  username: userAccounts.username,
  displayName: userAccounts.displayName,
}

/**
 * The one place that names an account where PostFuchs shows who did something
 * (#92): its display name, plus the username in brackets while another
 * account, active or removed, has the same display name; a removed account
 * says so, because its username may belong to a new account by now. Display
 * names need not be unique, but earlier actions must stay attributable.
 * `table` is the SQL name or alias of a joined user_account, never user input.
 */
export function accountLabelSql(table: string) {
  return `CASE WHEN EXISTS (SELECT 1 FROM user_account same_name
      WHERE same_name.display_name = ${table}.display_name
        AND same_name.id <> ${table}.id)
    THEN ${table}.display_name || ' (' || ${table}.username
      || CASE WHEN ${table}.deleted_at IS NULL THEN '' ELSE ', entfernt' END
      || ')'
    ELSE ${table}.display_name END`
}

export function getAccount(db: Db, id: number): Account | undefined {
  return db
    .select(accountColumns)
    .from(userAccounts)
    .where(and(active, eq(userAccounts.id, id)))
    .get()
}

export function findAccount(db: Db, username: string) {
  return db
    .select({
      ...accountColumns,
      passwordHash: userAccounts.passwordHash,
      passwordResetAt: userAccounts.passwordResetAt,
    })
    .from(userAccounts)
    .where(and(active, eq(userAccounts.username, username.toLowerCase())))
    .get()
}

export function setupRequired(db: Db) {
  return !db.select({ id: userAccounts.id }).from(userAccounts).limit(1).get()
}

export function listAccounts(db: Db) {
  return db
    .select({ ...accountColumns, createdAt: userAccounts.createdAt })
    .from(userAccounts)
    .where(active)
    .orderBy(userAccounts.username)
    .all()
}

/**
 * Without a display name the account shows its username as typed, as before
 * #92. The display name is never used to find or sign in an account.
 */
export function createAccount(
  db: Db,
  username: string,
  passwordHash: string,
  displayName: string = username,
) {
  return db
    .insert(userAccounts)
    .values({ username: username.toLowerCase(), displayName, passwordHash })
    .onConflictDoNothing()
    .returning(accountColumns)
    .get()
}

/** Changes the display name of an active account; the username stays. */
export function updateDisplayName(db: Db, id: number, displayName: string) {
  return db
    .update(userAccounts)
    .set({ displayName })
    .where(and(active, eq(userAccounts.id, id)))
    .returning(accountColumns)
    .get()
}

/** The language of an active account; undefined if there is none. */
export function accountLanguage(db: Db, id: number) {
  return db
    .select({ language: userAccounts.language })
    .from(userAccounts)
    .where(and(active, eq(userAccounts.id, id)))
    .get()
}

export function updateAccountLanguage(
  db: Db,
  id: number,
  language: string | null,
) {
  return db
    .update(userAccounts)
    .set({ language })
    .where(and(active, eq(userAccounts.id, id)))
    .returning({ language: userAccounts.language })
    .get()
}

export function deactivateAccount(db: Db, id: number) {
  db.update(userAccounts)
    .set({ deletedAt: sql`CURRENT_TIMESTAMP` })
    .where(eq(userAccounts.id, id))
    .run()
  deleteAccountSessions(db, id)
  // The account's questions and answers go with it (its links as well,
  // question_history_document cascades).
  db.delete(questionHistory).where(eq(questionHistory.accountId, id)).run()
}

export function updatePassword(
  db: Db,
  id: number,
  passwordHash: string,
  previousHash?: string,
  passwordResetAt?: number,
) {
  return (
    db
      .update(userAccounts)
      .set({ passwordHash, passwordResetAt })
      .where(
        and(
          active,
          eq(userAccounts.id, id),
          previousHash === undefined
            ? undefined
            : eq(userAccounts.passwordHash, previousHash),
        ),
      )
      .run().changes === 1
  )
}

export function deleteAccountSessions(db: Db, id: number, except?: string) {
  db.delete(sessions)
    .where(
      and(
        eq(sessions.accountId, id),
        except === undefined ? undefined : ne(sessions.id, except),
      ),
    )
    .run()
}
