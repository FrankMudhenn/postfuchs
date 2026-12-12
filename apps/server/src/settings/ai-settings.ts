import { createHash, randomUUID } from 'node:crypto'
import {
  aiProviders,
  type AiProvider,
  type AiSettings,
  type AiSettingsPatch,
  type AnalysisPolicy,
  type AnalysisPolicyPatch,
} from '@postfuchs/shared'
import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
} from 'drizzle-orm'
import { alias } from 'drizzle-orm/sqlite-core'
import { analysisHold, type StoredHold } from '../analysis/hold.js'
import { defaultModels } from '../analysis/provider.js'
import { reanalyzeByClick, waitingForAnalysis } from '../analysis/queue.js'
import {
  nextAnalysisRevision,
  readAnalysisPolicy,
  releasedForAnalysis,
} from '../analysis/release.js'
import type { AnalysisDb } from '../analysis/cases.js'
import type { AnalysisErrorCode } from '../analysis/errors.js'
import { accountLabelSql } from '../auth/accounts.js'
import type { Secret } from '../config.js'
import {
  aiProviderSettings,
  aiSettings,
  aiSettingsRevision,
  analysisRuns,
  documents,
  userAccounts,
} from '../db/schema.js'
import { activeDocuments } from '../documents/active.js'
import { canProcessPages } from '../documents/page-limit.js'
import type { KeyCrypto } from './key-crypto.js'

/** Errors that a new key, provider or model may resolve. */
const settingsErrors: AnalysisErrorCode[] = [
  'auth',
  'billing',
  'model_unavailable',
]

export interface ResolvedProvider {
  provider: AiProvider
  model: string
  apiKey: Secret
}

interface Options {
  db: AnalysisDb
  crypto: KeyCrypto
  /** ANTHROPIC_API_KEY from the environment: the fallback for Anthropic. */
  environmentKey?: Secret
  now?: () => Date
  /**
   * Whether a click started this letter and the queue has not taken it yet.
   * Kept by the queue in memory, so it is gone after a restart.
   */
  isStartedByHand?: (documentId: number) => boolean
  /**
   * Whether the queue is sending this letter right now, also after a new
   * text recognition made it wait again: its answer is still to come.
   */
  isSending?: (documentId: number) => boolean
}

type SettingsDb = Pick<AnalysisDb, 'select' | 'update'>

export function createAiSettings({
  db,
  crypto,
  environmentKey,
  now = () => new Date(),
  isStartedByHand = () => false,
  isSending = () => false,
}: Options) {
  // Names this run of the server; pages only tell runs apart by it (#297).
  const boot = randomUUID()
  let seq = 0
  /**
   * Every write raises the change counter in its own transaction (#297), so
   * an answer carries the state it was written with.
   */
  function nextRevision(database: Pick<AnalysisDb, 'insert'>): number {
    return database
      .insert(aiSettingsRevision)
      .values({ id: 1, revision: 1 })
      .onConflictDoUpdate({
        target: aiSettingsRevision.id,
        set: { revision: sql`${aiSettingsRevision.revision} + 1` },
      })
      .returning({ revision: aiSettingsRevision.revision })
      .get().revision
  }

  function currentRevision(database: SettingsDb = db) {
    return (
      database
        .select({ revision: aiSettingsRevision.revision })
        .from(aiSettingsRevision)
        .where(eq(aiSettingsRevision.id, 1))
        .get()?.revision ?? 0
    )
  }

  function providerRow(provider: AiProvider, database: SettingsDb = db) {
    return database
      .select()
      .from(aiProviderSettings)
      .where(eq(aiProviderSettings.provider, provider))
      .get()
  }

  function currentProvider(database: SettingsDb = db): AiProvider {
    return (
      database
        .select({ provider: aiSettings.activeProvider })
        .from(aiSettings)
        .where(eq(aiSettings.id, 1))
        .get()?.provider ?? 'anthropic'
    )
  }

  function keyOf(
    provider: AiProvider,
  ):
    | { source: 'settings'; apiKey: Secret }
    | { source: 'environment'; apiKey: Secret }
    | { source: 'unreadable'; apiKey?: never }
    | undefined {
    const stored = providerRow(provider)?.encryptedKey
    // Any stored value, even an empty one, is the stored key: if it cannot
    // be read, the analysis rests instead of falling back to the environment.
    if (stored != null) {
      const apiKey = crypto.decrypt(provider, stored)
      return apiKey ? { source: 'settings', apiKey } : { source: 'unreadable' }
    }
    if (provider === 'anthropic' && environmentKey)
      return { source: 'environment', apiKey: environmentKey }
    return undefined
  }

  function modelOf(provider: AiProvider, database: SettingsDb = db) {
    return providerRow(provider, database)?.model ?? defaultModels[provider]
  }

  /** The provider, model and key for a given provider, if it has a usable key. */
  function resolve(provider = currentProvider()): ResolvedProvider | undefined {
    const key = keyOf(provider)
    if (!key?.apiKey) return undefined
    return { provider, model: modelOf(provider), apiKey: key.apiKey }
  }

  function ensureProviderRow(
    provider: AiProvider,
    database: Pick<AnalysisDb, 'insert'>,
  ) {
    database
      .insert(aiProviderSettings)
      .values({ provider })
      .onConflictDoNothing()
      .run()
  }

  function releaseOtherShapes(timestamp: string, database: SettingsDb) {
    // Rejected under another provider or model than the one in use now: the
    // current one gets its try. This also covers a change made while the
    // request ran, when the new provider had no key yet (#64). Model names
    // never contain a space (aiModelSchema), so it separates the two.
    const provider = currentProvider(database)
    const lastShape = sql`(SELECT coalesce(${analysisRuns.provider}, 'anthropic') || ' ' || coalesce(${analysisRuns.requestedModel}, ${analysisRuns.model}, '')
      FROM ${analysisRuns} WHERE ${analysisRuns.documentId} = ${documents.id}
      ORDER BY ${analysisRuns.id} DESC LIMIT 1)`
    database
      .update(documents)
      .set({ analysisNextAttemptAt: timestamp })
      .where(
        and(
          eq(documents.analysisStatus, 'error'),
          inArray(documents.analysisErrorCode, [
            'bad_request',
            'request_format',
          ]),
          sql`${lastShape} <> ${`${provider} ${modelOf(provider, database)}`}`,
        ),
      )
      .run()
  }

  /**
   * Letters that failed because of the key, the balance or the model are
   * tried again right away after a change, instead of after their back-off.
   * A new provider or model also gets one more try for letters it rejected
   * as a bad request (e.g. a parameter the previous model did not accept),
   * even if those had stopped retrying.
   */
  function releaseWaitingLetters(modelChanged: boolean, database: SettingsDb) {
    const timestamp = now().toISOString()
    releaseOtherShapes(timestamp, database)
    database
      .update(documents)
      .set({ analysisNextAttemptAt: timestamp })
      .where(
        and(
          eq(documents.analysisStatus, 'error'),
          or(
            and(
              isNotNull(documents.analysisNextAttemptAt),
              inArray(documents.analysisErrorCode, settingsErrors),
            ),
            modelChanged
              ? inArray(documents.analysisErrorCode, [
                  'bad_request',
                  'request_format',
                ])
              : undefined,
          ),
        ),
      )
      .run()
  }

  const keyEditor = alias(userAccounts, 'key_editor')

  // trash-guard: activeDocuments leaves out letters in the trash
  /** The letter's analysis revision (#293). */
  function letterRevision(documentId: number) {
    return (
      db
        .select({ revision: activeDocuments.analysisRevision })
        .from(activeDocuments)
        .where(eq(activeDocuments.id, documentId))
        .get()?.revision ?? -1
    )
  }

  /** Whether the analysis is held for the provider and model in use. */
  function hold() {
    const provider = currentProvider()
    return analysisHold(db, { provider, model: modelOf(provider) })
  }

  /**
   * The letter of the hold is on its way again and has no answer yet: it is
   * being sent (also after a new text recognition while its request is out),
   * or it waits with a standing click (the trash takes it back) that lets it
   * past the hold, as the queue decides it: at an unclear delivery or an
   * exhausted balance the click on the letter is enough, also from
   * "Analysieren" for several letters; at a rejected format only a click the
   * queue knows about (after a restart the letter waits for a new one).
   * For the page only (`byItself`): at an exhausted balance a waiting letter
   * also goes without a click once automatic analysis lets it (#321), by the
   * queue's own condition, and only while a usable key lets the queue send
   * at all. A click is never refused for that: it is decided by the click
   * alone, so it still counts when automatic analysis is switched off.
   */
  function isRetrying(
    { documentId, reason }: StoredHold,
    { byItself = false } = {},
  ) {
    const letter = db
      .select({
        status: activeDocuments.analysisStatus,
        ocrStatus: activeDocuments.ocrStatus,
        source: activeDocuments.source,
        releasedAt: activeDocuments.analysisReleasedAt,
        released: sql<number>`${releasedForAnalysis(
          readAnalysisPolicy(db),
          now(),
          activeDocuments,
        )}`,
      })
      .from(activeDocuments)
      .where(eq(activeDocuments.id, documentId))
      .get()
    return (
      letter?.status === 'running' ||
      isSending(documentId) ||
      (letter?.status === 'pending' &&
        ((letter.releasedAt !== null &&
          (reason !== 'request_format' || isStartedByHand(documentId))) ||
          (byItself &&
            reason === 'billing' &&
            resolve() !== undefined &&
            letter.ocrStatus === 'complete' &&
            letter.source === 'scan' &&
            Boolean(letter.released))))
    )
  }

  /**
   * Only a click can release a letter while automatic analysis is off.
   * Preview the rest using the queue's rules. Bind the confirmation to the
   * same letters, provider settings and deadlines, without exposing IDs.
   */
  function automaticRelease(
    database: SettingsDb,
    delayMinutes: number,
    at: Date,
    revision: number,
  ) {
    // While the worker reads the PDF it has claimed the letter, but still
    // checks the policy before sending. Switching back on can release it.
    const affected = (deadline?: Date) =>
      or(
        waitingForAnalysis(activeDocuments, deadline),
        and(
          eq(activeDocuments.source, 'scan'),
          eq(activeDocuments.ocrStatus, 'complete'),
          eq(activeDocuments.analysisStatus, 'running'),
          inArray(activeDocuments.analysisDispatch, [
            'preparing',
            'preparing_retry',
          ]),
        ),
      )
    // Imported scans can go out as soon as text recognition finishes.
    // Count them as due later without changing what the queue may send.
    const awaitingText = and(
      eq(activeDocuments.source, 'scan'),
      eq(activeDocuments.analysisStatus, 'pending'),
      inArray(activeDocuments.ocrStatus, ['pending', 'running']),
      canProcessPages(activeDocuments),
    )
    const letters = database
      .select({
        id: activeDocuments.id,
        revision: activeDocuments.analysisRevision,
        textReady: sql<number>`${activeDocuments.ocrStatus} = 'complete'`,
        receivedAt: activeDocuments.receivedAt,
        retry: activeDocuments.analysisNextAttemptAt,
        due: sql<number>`${releasedForAnalysis(
          { automatic: true, delayMinutes },
          at,
          activeDocuments,
        )} AND ${affected(at)}`,
      })
      .from(activeDocuments)
      .where(
        and(
          isNull(activeDocuments.analysisReleasedAt),
          or(affected(), awaitingText),
        ),
      )
      .orderBy(activeDocuments.id)
      .all()
    const stamp = createHash('sha256').update(
      JSON.stringify([boot, revision, delayMinutes]),
    )
    let dueNow = 0
    let dueLater = 0
    for (const letter of letters) {
      stamp.update(JSON.stringify(letter))
      if (letter.due) dueNow++
      else dueLater++
    }
    if (!dueNow && !dueLater) return undefined
    return { dueNow, dueLater, stamp: stamp.digest('hex') }
  }

  const store = {
    resolve,

    isReady: () => resolve() !== undefined,

    hold,

    /**
     * "Erneut versuchen" for a held analysis: the letter that caused the
     * hold goes out once more (e.g. after topping up the balance or an
     * update of PostFuchs); if the provider accepts it, the others follow.
     */
    retryHeld(
      run: number,
      revision: number,
    ):
      | { result: 'released'; documentId: number }
      | { result: 'retrying' }
      | { result: 'changed' | 'not-released'; settings: AiSettings } {
      const changed = () => ({
        result: 'changed' as const,
        settings: store.get(),
      })
      // One transaction: a refusal carries the state it was decided on.
      return db.transaction(
        () => {
          const held = hold()
          // The page showed another hold, or none is left: a click on an old
          // hold could send a letter again that the provider just rejected.
          if (held?.run !== run) return changed()
          // Already on its way: a second click sends nothing more, but
          // like any click it changes the letter's state (#293), so a page
          // that showed the letter before gets "inzwischen geändert". A click
          // made for an older state of the letter changes nothing.
          if (isRetrying(held)) {
            const bumped = db
              .update(documents)
              .set({ analysisRevision: nextAnalysisRevision })
              .where(
                and(
                  eq(documents.id, held.documentId),
                  isNull(documents.deletedAt),
                  eq(documents.analysisRevision, revision),
                ),
              )
              .run()
            return bumped.changes > 0
              ? { result: 'retrying' as const }
              : changed()
          }
          // A click: the letter goes out without waiting (#170), but only in
          // the state the page showed (#293): trash and restore in between
          // took the click back.
          const clicked = reanalyzeByClick(db, held.documentId, {
            at: now(),
            revision,
          })
          // Only the releasing statement says what it released. Nothing
          // released: a click made for an older state of the letter hears
          // that it changed; otherwise the letter cannot go right now (e.g.
          // its text is being recognized again), and the page must not say a
          // letter is on its way.
          if (clicked !== 'queued' && clicked !== 'released')
            return letterRevision(held.documentId) === revision
              ? { result: 'not-released' as const, settings: store.get() }
              : changed()
          return { result: 'released' as const, documentId: held.documentId }
        },
        { behavior: 'immediate' },
      )
    },

    get(): AiSettings {
      const settings = db
        .select({
          activeProvider: aiSettings.activeProvider,
          updatedAt: aiSettings.updatedAt,
          by: sql<string | null>`${sql.raw(accountLabelSql('"user_account"'))}`,
        })
        .from(aiSettings)
        .leftJoin(
          userAccounts,
          eq(userAccounts.id, aiSettings.updatedByAccountId),
        )
        .where(eq(aiSettings.id, 1))
        .get()
      const rows = db
        .select({
          provider: aiProviderSettings.provider,
          keyUpdatedAt: aiProviderSettings.keyUpdatedAt,
          keyHint: aiProviderSettings.keyHint,
          keyRevision: aiProviderSettings.keyRevision,
          by: sql<string | null>`${sql.raw(accountLabelSql('"key_editor"'))}`,
        })
        .from(aiProviderSettings)
        .leftJoin(
          keyEditor,
          eq(keyEditor.id, aiProviderSettings.keyUpdatedByAccountId),
        )
        .all()
      const waiting = db
        .select({ count: count() })
        .from(activeDocuments)
        .where(
          and(
            eq(activeDocuments.source, 'scan'),
            eq(activeDocuments.ocrStatus, 'complete'),
            eq(activeDocuments.analysisStatus, 'pending'),
          ),
        )
        .get()
      const [problem] = db
        .select({ code: activeDocuments.analysisErrorCode, documents: count() })
        .from(activeDocuments)
        .where(
          and(
            eq(activeDocuments.source, 'scan'),
            eq(activeDocuments.analysisStatus, 'error'),
            inArray(activeDocuments.analysisErrorCode, settingsErrors),
          ),
        )
        .groupBy(activeDocuments.analysisErrorCode)
        .orderBy(desc(count()), asc(activeDocuments.analysisErrorCode))
        .limit(1)
        .all()

      const providers = Object.fromEntries(
        aiProviders.map((provider) => {
          const row = rows.find((entry) => entry.provider === provider)
          const key = keyOf(provider)
          return [
            provider,
            {
              model: modelOf(provider),
              defaultModel: defaultModels[provider],
              keySource: key?.source ?? null,
              environmentFallback:
                provider === 'anthropic' && environmentKey !== undefined,
              keyHint:
                key?.source === 'environment' ? null : (row?.keyHint ?? null),
              keyChanged: row?.keyUpdatedAt
                ? { at: row.keyUpdatedAt, by: row.by ?? null }
                : null,
              keyRevision: row?.keyRevision ?? 0,
            },
          ]
        }),
      ) as AiSettings['providers']

      const held = hold()
      const analysis = readAnalysisPolicy(db)
      const revision = currentRevision()
      const release = analysis.automatic
        ? undefined
        : automaticRelease(db, analysis.delayMinutes, now(), revision)
      // get() is synchronous from the first read above to here (better-sqlite3,
      // no await), so no other request changes anything in between: `seq`
      // orders the states exactly as the server had them (#297).
      seq += 1
      return {
        revision,
        served: { boot, seq },
        activeProvider: settings?.activeProvider ?? 'anthropic',
        analysis,
        ...(release && { automaticRelease: release }),
        analysisReady: resolve() !== undefined,
        waitingDocuments: waiting?.count ?? 0,
        keyProblem:
          problem?.code === 'auth' ||
          problem?.code === 'billing' ||
          problem?.code === 'model_unavailable'
            ? { code: problem.code, documents: problem.documents }
            : null,
        analysisHold: held
          ? {
              reason: held.reason,
              run: held.run,
              retrying: isRetrying(held, { byItself: true }),
              revision: letterRevision(held.documentId),
            }
          : null,
        changed: settings
          ? { at: settings.updatedAt, by: settings.by ?? null }
          : null,
        providers,
      }
    },

    update(accountId: number, patch: AiSettingsPatch) {
      const timestamp = now().toISOString()
      db.transaction(
        (tx) => {
          nextRevision(tx)
          const previousProvider = currentProvider(tx)
          const previousModel = modelOf(previousProvider, tx)
          const activeProvider = patch.activeProvider ?? previousProvider
          tx.insert(aiSettings)
            .values({
              id: 1,
              activeProvider,
              updatedAt: timestamp,
              updatedByAccountId: accountId,
            })
            .onConflictDoUpdate({
              target: aiSettings.id,
              set: {
                activeProvider,
                updatedAt: timestamp,
                updatedByAccountId: accountId,
              },
            })
            .run()
          for (const provider of aiProviders) {
            const selectedModel = patch.models?.[provider]
            if (selectedModel === undefined) continue
            // The preset is stored as "no choice", so a later update of the
            // preset reaches households that never picked a model themselves.
            const model =
              selectedModel === defaultModels[provider] ? null : selectedModel
            tx.insert(aiProviderSettings)
              .values({ provider, model })
              .onConflictDoUpdate({
                target: aiProviderSettings.provider,
                set: { model },
              })
              .run()
          }
          const changed =
            previousProvider !== activeProvider ||
            previousModel !== modelOf(activeProvider, tx)
          if (changed) releaseWaitingLetters(true, tx)
          // Saved again unchanged: a letter rejected under the settings before
          // still gets its try with these (e.g. a change during its request).
          else releaseOtherShapes(now().toISOString(), tx)
        },
        { behavior: 'immediate' },
      )
    },

    /**
     * When letters go to the analysis by themselves (#170). A new waiting
     * time applies at once to every waiting letter: it is counted from the
     * stored arrival, not from a timer.
     */
    updatePolicy(accountId: number, patch: AnalysisPolicyPatch) {
      return db.transaction(
        (tx) => {
          const at = now()
          const timestamp = at.toISOString()
          const before = readAnalysisPolicy(tx)
          const revision = currentRevision(tx)
          const policy: AnalysisPolicy = {
            automatic: patch.automatic ?? before.automatic,
            delayMinutes: patch.delayMinutes ?? before.delayMinutes,
          }
          const release =
            !before.automatic && policy.automatic
              ? automaticRelease(tx, policy.delayMinutes, at, revision)
              : undefined
          if (
            patch.ifWaiting !== release?.stamp ||
            (patch.ifRevision !== undefined && patch.ifRevision !== revision) ||
            (patch.ifAutomatic !== undefined &&
              before.automatic !== patch.ifAutomatic)
          )
            return { saved: false as const, settings: store.get() }
          nextRevision(tx)
          tx.insert(aiSettings)
            .values({
              id: 1,
              activeProvider: currentProvider(tx),
              analysisAutomatic: policy.automatic,
              analysisDelayMinutes: policy.delayMinutes,
              updatedAt: timestamp,
              updatedByAccountId: accountId,
            })
            .onConflictDoUpdate({
              target: aiSettings.id,
              set: {
                analysisAutomatic: policy.automatic,
                analysisDelayMinutes: policy.delayMinutes,
                updatedAt: timestamp,
                updatedByAccountId: accountId,
              },
            })
            .run()
          return { saved: true as const }
        },
        { behavior: 'immediate' },
      )
    },

    setKey(accountId: number, provider: AiProvider, apiKey: Secret) {
      const encryptedKey = crypto.encrypt(provider, apiKey)
      db.transaction(
        (tx) => {
          const revision = nextRevision(tx)
          ensureProviderRow(provider, tx)
          tx.update(aiProviderSettings)
            .set({
              encryptedKey,
              keyHint: apiKey.reveal().slice(-4),
              keyUpdatedAt: now().toISOString(),
              keyUpdatedByAccountId: accountId,
              keyRevision: revision,
            })
            .where(eq(aiProviderSettings.provider, provider))
            .run()
          // A key for the provider not in use changes nothing for waiting letters.
          if (provider === currentProvider(tx)) releaseWaitingLetters(false, tx)
        },
        { behavior: 'immediate' },
      )
    },

    /**
     * Deletes the stored key, but only the one the page showed (#297): with
     * `ifKey` the key state from `keyRevision`, or `any` for whatever key is
     * stored now. Returns false and changes nothing if the key changed since.
     */
    deleteKey(
      accountId: number,
      provider: AiProvider,
      ifKey: number | 'any',
    ): { deleted: true } | { deleted: false; settings: AiSettings } {
      return db.transaction(
        (tx) => {
          const keyRevision = providerRow(provider, tx)?.keyRevision ?? 0
          // A refusal carries the state it was decided on (#297).
          if (ifKey !== 'any' && ifKey !== keyRevision)
            return { deleted: false as const, settings: store.get() }
          const revision = nextRevision(tx)
          ensureProviderRow(provider, tx)
          tx.update(aiProviderSettings)
            .set({
              encryptedKey: null,
              keyHint: null,
              keyUpdatedAt: now().toISOString(),
              keyUpdatedByAccountId: accountId,
              keyRevision: revision,
            })
            .where(eq(aiProviderSettings.provider, provider))
            .run()
          // With ANTHROPIC_API_KEY as fallback, deleting means another key.
          if (provider === currentProvider(tx)) releaseWaitingLetters(false, tx)
          return { deleted: true as const }
        },
        { behavior: 'immediate' },
      )
    },

    keySource: (provider: AiProvider) => keyOf(provider)?.source ?? null,
  }
  return store
}

export type AiSettingsStore = ReturnType<typeof createAiSettings>
