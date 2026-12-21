import { createHash } from 'node:crypto'
import type { Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import fastifyStatic from '@fastify/static'
import {
  csrfInvalidCode,
  ingestionStatusSchema,
  statusResponseSchema,
  type StatusResponse,
  type ScannerFolder,
} from '@postfuchs/shared'
import Fastify, {
  LogController,
  type FastifyError,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from 'fastify'
import rootPackage from '../../../package.json' with { type: 'json' }
import { createAnalysisWorker, createExtractor } from './analysis/index.js'
import type { ProviderFetch } from './analysis/provider.js'
import { errorBody, sendError } from './api-errors.js'
import { isApiPath, registerAuth, requestPathname } from './auth/plugin.js'
import { loadSessionSecret } from './auth/secret.js'
import { registerHouseholdRoutes } from './settings/household-routes.js'
import { setTimeZone } from './calendar.js'
import type { Config } from './config.js'
import { checkDatabase, openDatabase } from './database.js'
import { registerContractRoutes } from './contracts/routes.js'
import { registerHandFilingRoutes } from './folders/hand-routes.js'
import { registerFolderRoutes } from './folders/routes.js'
import { registerFilingRuleRoutes } from './folders/rule-routes.js'
import { registerDocumentRoutes } from './documents/routes.js'
import {
  createLargePages,
  type LargePageLimits,
  type RenderPage,
} from './documents/large-pages.js'
import { renderPage } from './ingestion/tools.js'
import { registerNoteRoutes } from './notes/routes.js'
import { registerQuestionRoutes } from './questions/routes.js'
import { startPlannerStatistics } from './planner-statistics.js'
import { registerTaskRoutes } from './tasks/routes.js'
import { registerPaymentRoutes } from './payments/routes.js'
import { guardLettersInTrash, registerTrashRoutes } from './trash/routes.js'
import { startTrashSweeper, sweepTrash } from './trash/trash.js'
import { registerSenderRoutes } from './senders/routes.js'
import { createAiSettings } from './settings/ai-settings.js'
import { createKeyCrypto, type KeyCrypto } from './settings/key-crypto.js'
import { registerSettingsRoutes } from './settings/routes.js'
import { prepareHandover } from './ingestion/handover.js'
import { startIngestion, type IngestionOptions } from './ingestion/index.js'
import { buildHeader, readBuildId } from './build-id.js'
import { ingestionStatus, ingestionWorking } from './ingestion/status.js'
import { acquireFolderLocks } from './ingestion/lock.js'
import { createScannerStore } from './sftp/accounts.js'
import { ScannerActivity } from './sftp/activity.js'
import {
  legacySignatureUsable,
  loadHostKeys,
  type HostKey,
} from './sftp/host-keys.js'
import {
  createReceiver,
  scannerFolderIntakes,
  type Receiver,
  type ReceiverLimits,
} from './sftp/receiver.js'
import { registerScannerRoutes } from './sftp/routes.js'
import { registerBackupRoutes } from './backup/routes.js'
import {
  createBackupService,
  type BackupService,
  type BackupServiceOptions,
} from './backup/service.js'
import { registerCalendarRoutes } from './caldav/routes.js'
import {
  createCalendarService,
  type CalendarService,
  type CalendarServiceOptions,
} from './caldav/service.js'
import { createStorage, type StorageOptions } from './storage/space.js'
import { registerStorageRoutes } from './storage/routes.js'
import { proxyTrust, registerProxyChecks } from './proxy.js'

const frameProtectionHeaders = {
  'Content-Security-Policy': "frame-ancestors 'none'",
  'X-Frame-Options': 'DENY',
}

const fileExtension =
  /\.(?:pdf|js|mjs|css|map|json|webmanifest|html?|png|jpe?g|webp|avif|gif|svg|ico|txt|woff2?)$/iu

/**
 * Whether an unmatched request should get the app shell (index.html).
 * Only page navigations qualify, so a missing asset or PDF (e.g. an outdated
 * bundle after an update) still gets a real 404, even though browsers also
 * accept HTML when opening a file directly. Dots elsewhere in a page path
 * (e.g. /absender/dr.mueller) are fine.
 */
export function isPageNavigation(
  method: string,
  url: string,
  accept: string | undefined,
) {
  if ((method !== 'GET' && method !== 'HEAD') || !accept?.includes('text/html'))
    return false

  let pathname: string
  try {
    pathname = requestPathname(url) || '/'
  } catch {
    return false
  }
  const isApi = pathname === '/api' || pathname.startsWith('/api/')
  const isFile =
    pathname === '/assets' ||
    pathname.startsWith('/assets/') ||
    fileExtension.test(pathname)
  return !isApi && !isFile
}

type RegisteredRoute = { method: string; url: string; public: boolean }
const routesByApp = new WeakMap<FastifyInstance, RegisteredRoute[]>()

/** Call after the app is ready so plugin routes are included. */
export function listRoutes(app: FastifyInstance): readonly RegisteredRoute[] {
  return (routesByApp.get(app) ?? []).map((route) => ({ ...route }))
}

type BuildOptions = {
  webRoot?: string
  /** The SFTP receiver (#68); it runs only if `config.sftpPort` is set. */
  sftp?: {
    limits?: Partial<ReceiverLimits>
    /** Monotonic milliseconds for the login brake. */
    clock?: () => number
    verifyPassword?: (password: string, hash?: string) => Promise<boolean>
  }
  /** Clock for "today" (overdue payments, backup schedule); tests set it. */
  now?: () => Date
  /** Tests only: history entries kept per account (questions/history.ts). */
  questionHistoryLimit?: number
  /** How free space is measured (#69); tests pass their own. */
  storage?: Pick<StorageOptions, 'measure' | 'archiveTtlMs'>
  /** Backup to the NAS (#69); tests shorten waits or turn the timer off. */
  backup?: Pick<
    BackupServiceOptions,
    | 'retryAfterMs'
    | 'tickMs'
    | 'folderOnOtherDrive'
    | 'hostKeyTimeoutMs'
    | 'sftpOperationMs'
    | 'webdavOperationMs'
    | 'ftpOperationMs'
    | 'certificateTimeoutMs'
    | 'certificateAuthorities'
  >
  calendar?: Pick<CalendarServiceOptions, 'network' | 'tickMs' | 'nudgeDelayMs'>
  logStream?: Writable
  /** Larger page images (#146); tests pass their own renderer or limits. */
  largePages?: { render?: RenderPage; limits?: Partial<LargePageLimits> }
  analysis?: {
    /** Replaces the network for provider requests (tests use a fake server). */
    fetch?: ProviderFetch
    start?: boolean
  }
}

/**
 * Test mode never reaches a real provider: without a fake server from the
 * test, every provider request fails as if the network were down. This keeps
 * the browser tests (built server, NODE_ENV=test) away from Anthropic and OpenAI.
 */
const offlineFetch: ProviderFetch = () =>
  Promise.reject(new TypeError('fetch failed'))

declare module 'fastify' {
  interface FastifyInstance {
    analysisWorker: ReturnType<typeof createAnalysisWorker>
    /** The backup to the NAS (#69). */
    backupService: BackupService
    calendarService: CalendarService
  }
}

export function buildApp(
  config: Config,
  ingestionOptions?: IngestionOptions,
  options: BuildOptions = {},
) {
  const analysisOptions = options.analysis ?? {}
  // Every business day (overdue, arrival day) in the configured zone (#84).
  setTimeZone(config.timeZone)
  // Only the configured proxies, never all senders and never a hop count (#132).
  const trust = proxyTrust(config.trustedProxies)
  const app = Fastify({
    trustProxy: trust ?? false,
    // Never log letter content, OCR text, extracted fields, or secrets. Log only IDs, counts, durations, and states.
    logger: {
      level: config.logLevel,
      stream: options.logStream,
      redact: [
        'req.headers.authorization',
        'req.headers.cookie',
        'headers.authorization',
        'headers.cookie',
        'req.headers["x-csrf-token"]',
        'headers["x-csrf-token"]',
        'res.headers["set-cookie"]',
        'headers["set-cookie"]',
        'apiKey',
        '*.apiKey',
        'anthropicApiKey',
        '*.anthropicApiKey',
        'ANTHROPIC_API_KEY',
        '*.ANTHROPIC_API_KEY',
        'OPENAI_API_KEY',
        '*.OPENAI_API_KEY',
        'body.apiKey',
        '*.body.apiKey',
        'encryptedKey',
        '*.encryptedKey',
        'password',
        '*.password',
        'currentPassword',
        '*.currentPassword',
        'newPassword',
        '*.newPassword',
        'setupCode',
        '*.setupCode',
        'POSTFUCHS_SETUP_CODE',
        '*.POSTFUCHS_SETUP_CODE',
        'sftpPasswordEncrypted',
        '*.sftpPasswordEncrypted',
      ],
    },
    logController: new LogController({ disableRequestLogging: true }),
    clientErrorHandler: (error, socket) => {
      if (error.code === 'ECONNRESET' || !socket.writable) return

      // Parser errors can include the raw HTTP packet.
      const body = JSON.stringify(errorBody('malformed-http'))
      socket.end(
        [
          'HTTP/1.1 400 Bad Request',
          'Connection: close',
          'Content-Type: application/json; charset=utf-8',
          ...Object.entries(frameProtectionHeaders).map(
            ([name, value]) => `${name}: ${value}`,
          ),
          `Content-Length: ${Buffer.byteLength(body)}`,
          '',
          body,
        ].join('\r\n'),
      )
    },
    frameworkErrors: (_error, _request, reply: FastifyReply) =>
      sendError(reply.headers(frameProtectionHeaders), 400, 'invalid-request'),
  })

  const webRoot =
    options.webRoot ??
    fileURLToPath(new URL('../../web/dist/', import.meta.url))
  // Every answer names the web build, so an open page notices an update (#102).
  const buildId = readBuildId(webRoot)
  if (buildId !== undefined)
    app.addHook('onRequest', async (_request, reply) => {
      reply.header(buildHeader, buildId)
    })
  if (config.nodeEnv === 'production')
    app.addHook('onRequest', async (request, reply) => {
      if (!isApiPath(request.url)) reply.headers(frameProtectionHeaders)
    })
  // Before the session plugin, after the build header: a page left open on
  // the old address learns of an update and reloads once into the notice.
  const proxyChecks = registerProxyChecks(app, {
    trust,
    httpsOnly: config.httpsOnly,
    now: options.now ?? (() => new Date()),
  })

  const routes: RegisteredRoute[] = []
  routesByApp.set(app, routes)
  app.addHook('onRoute', (route) => {
    for (const method of [route.method].flat()) {
      routes.push({
        method,
        url: route.url,
        // An encapsulated plugin can mark a route public in its own onRoute hook.
        get public() {
          return route.config?.public === true
        },
      })
    }
  })

  // The analysis worker resets "running" letters on start, so like ingestion
  // it needs the archive to itself. It runs even without a key and simply
  // waits until one is set. Only tests that switch ingestion off get no worker
  // by default (unless a key is in the environment), so they can open a
  // second app on the same folders.
  const startsAnalysis =
    analysisOptions.start ??
    (ingestionOptions?.enabled !== false ||
      config.anthropicApiKey !== undefined)
  const releaseArchiveLock =
    ingestionOptions?.enabled === false && !startsAnalysis
      ? undefined
      : acquireFolderLocks(config.archiveDir, config.dataDir)
  // Scan folders whose handover folder could not be created: shown on the
  // status page until it can be (#17).
  const uncreatedHandovers: string[] = []
  if (ingestionOptions?.enabled !== false) {
    try {
      const scanFolders: Parameters<typeof prepareHandover>[0] = [
        { variable: 'POSTFUCHS_SCAN_DIR', path: config.scanDir },
        { variable: 'POSTFUCHS_SCAN_PRIVATE_DIR', path: config.scanPrivateDir },
        ...(config.scanLegacyDir === undefined
          ? []
          : [
              {
                variable: 'POSTFUCHS_SCAN_LEGACY_DIR' as const,
                path: config.scanLegacyDir,
              },
            ]),
      ]
      for (const problem of prepareHandover(scanFolders)) {
        app.log.error({ code: 'HANDOVER_DIR_INVALID' }, problem.message)
        const folder = scanFolders.find(
          ({ variable }) => variable === problem.variable,
        )
        if (problem.missing && folder) uncreatedHandovers.push(folder.path)
      }
    } catch (error) {
      releaseArchiveLock?.()
      throw error
    }
  }
  let database: ReturnType<typeof openDatabase>
  let sessionSecret: Buffer
  let keyCrypto: KeyCrypto
  let backup: BackupService
  let calendar: CalendarService
  // Only the file name is logged, never the secret.
  const permissionsFixed = (fileName: string) =>
    app.log.warn(
      { code: 'DATA_FILE_PERMISSIONS_FIXED', file: fileName },
      'Die Rechte einer Datei im Datenordner waren zu offen und wurden auf „nur PostFuchs“ gesetzt.',
    )
  try {
    sessionSecret = loadSessionSecret(config.dataDir, permissionsFixed)
    keyCrypto = createKeyCrypto(config.dataDir, permissionsFixed)
    database = openDatabase(config.dataDir, permissionsFixed, (count) =>
      // Only the number, never which letters (#212).
      app.log.info(
        { code: 'ANALYSIS_HELD_AFTER_UPDATE', count },
        'Nach dem Update warten Briefe auf einen Klick auf „Erneut versuchen“.',
      ),
    )
    try {
      backup = createBackupService({
        // Test runs keep every folder on one drive; there the check for an
        // unmounted share would refuse the backup folder.
        folderOnOtherDrive: config.nodeEnv !== 'test',
        ...options.backup,
        sqlite: database.sqlite,
        db: database.db,
        config,
        logger: app.log.child({}),
        now: options.now,
        onPermissionsFixed: permissionsFixed,
      })
      calendar = createCalendarService({
        database,
        dataDir: config.dataDir,
        logger: app.log.child({}),
        now: options.now,
        onPermissionsFixed: permissionsFixed,
        tickMs: config.nodeEnv === 'test' ? 0 : undefined,
        ...options.calendar,
      })
    } catch (error) {
      database.sqlite.close()
      throw error
    }
  } catch (cause) {
    releaseArchiveLock?.()
    throw new Error(
      'Die PostFuchs-Datenbank konnte nicht geöffnet oder eingerichtet werden.',
      { cause },
    )
  }
  const providerFetch =
    analysisOptions.fetch ??
    (config.nodeEnv === 'test' ? offlineFetch : undefined)
  const aiSettings = createAiSettings({
    db: database.db,
    crypto: keyCrypto,
    environmentKey: config.anthropicApiKey,
    now: options.now,
    // Asked only once a request comes in, after the worker exists.
    isStartedByHand: (documentId) => analysisWorker.isStartedByHand(documentId),
    isSending: (documentId) => analysisWorker.isSending(documentId),
  })
  const analysisWorker = createAnalysisWorker({
    db: database.db,
    config,
    getExtractor: () => {
      const resolved = aiSettings.resolve()
      if (!resolved) return undefined
      return {
        ...createExtractor(resolved.provider, {
          apiKey: resolved.apiKey,
          model: resolved.model,
          fetch: providerFetch,
        }),
        fingerprint: createHash('sha256')
          .update(
            `${resolved.provider}\0${resolved.model}\0${resolved.apiKey.reveal()}`,
          )
          .digest('hex'),
      }
    },
    logger: app.log,
  })
  app.decorate('analysisWorker', analysisWorker)
  app.decorate('backupService', backup)
  app.decorate('calendarService', calendar)
  if (startsAnalysis) {
    app.addHook('onReady', async () => analysisWorker.start())
  }
  const storage = createStorage(config, {
    ...options.storage,
    now: options.now,
    logger: app.log,
  })
  let ingestion: ReturnType<typeof startIngestion> | undefined
  const scannerStore = createScannerStore(database.db)
  const scannerActivity = new ScannerActivity()
  // Created on first use: making the RSA key takes a moment.
  let hostKeys: HostKey[] | undefined
  const loadKeys = () =>
    (hostKeys ??= loadHostKeys(config.dataDir, permissionsFixed))
  let legacyUsable: boolean | undefined
  const legacyAvailable = () => {
    try {
      return (legacyUsable ??= legacySignatureUsable(loadKeys()))
    } catch {
      return false
    }
  }
  let receiver: Receiver | undefined
  let receiverStart: Promise<void> | undefined
  let closing = false
  // The trash sweep (#81), stopped before the database closes.
  let stopTrashSweeper: (() => Promise<void>) | undefined
  let sftpPort: number | undefined
  // A failed listen must leave staging files and running documents intact.
  app.addHook('onListen', async () => {
    const started = startIngestion(config, database.db, app.log.child({}), {
      uncreatedHandovers,
      roomForFiling: storage.roomForFiling,
      ...ingestionOptions,
      // Text recognised: analyse without waiting for the next poll.
      onTextRecognized: () => analysisWorker.wake(),
    })
    ingestion = started
    if (!closing) await backup.start()
    if (!closing) calendar.start()
    if (config.sftpPort === undefined) return
    // Fastify does not wait for this hook before it may close again: the
    // receiver must neither open after closing began nor be missed by it.
    receiverStart = startReceiver(started, config.sftpPort)
    await receiverStart
  })
  const scanDirectories: Partial<Record<ScannerFolder, string>> = {
    post: config.scanDir,
    privat: config.scanPrivateDir,
    ...(config.scanLegacyDir !== undefined && {
      altbestand: config.scanLegacyDir,
    }),
  }
  async function startReceiver(
    started: ReturnType<typeof startIngestion>,
    port: number,
  ) {
    if (closing) return
    try {
      await started.removeStaleReceives()
      receiver = createReceiver({
        host: config.host,
        port,
        hostKeys: loadKeys(),
        store: scannerStore,
        activity: scannerActivity,
        receive: (folder) => started.receive(scannerFolderIntakes[folder]),
        scanDirectories,
        hasRoom: (folder) => {
          const directory = scanDirectories[folder]
          return directory === undefined
            ? Promise.reject(new Error('no such folder'))
            : storage.roomForLetter(directory)
        },
        logger: app.log.child({}),
        ...options.sftp,
      })
      if (closing) {
        receiver = undefined
        return
      }
      sftpPort = await receiver.listen()
      app.log.info({ code: 'SFTP_LISTENING', port: sftpPort })
    } catch (error) {
      // The rest of PostFuchs keeps running; the page "Scanner" says so.
      app.log.error(
        { code: findErrorCode(error) ?? 'SFTP_START_FAILED' },
        'Der Scanner-Empfang (SFTP) konnte nicht starten. Bitte POSTFUCHS_SFTP_PORT und die Server-Schlüssel im Datenordner prüfen.',
      )
      await receiver?.stop().catch(() => undefined)
      receiver = undefined
    }
  }
  // Started next to the hook that stops it, so no error in between can
  // leave it running.
  const stopPlannerStatistics = startPlannerStatistics(database.sqlite, app.log)
  app.addHook('onClose', async () => {
    closing = true
    stopPlannerStatistics()
    await receiverStart
    await stopTrashSweeper?.().catch(() => undefined)
    try {
      try {
        // No file may come in after the ingestion stopped.
        await receiver?.stop().catch(() => undefined)
        await ingestion?.stop()
      } finally {
        // Even if ingestion fails to stop, no request may outlive the database.
        try {
          await analysisWorker.stop()
        } finally {
          try {
            await backup.stop()
          } finally {
            await calendar.stop()
          }
        }
      }
    } finally {
      try {
        database.sqlite.close()
      } finally {
        releaseArchiveLock?.()
      }
    }
  })

  app.setErrorHandler<FastifyError>((error, request, reply) => {
    const status =
      error.statusCode && error.statusCode >= 400 && error.statusCode < 500
        ? error.statusCode
        : 500
    if (status === 500) {
      request.log.error(
        { requestId: request.id, status },
        'Die Anfrage konnte nicht verarbeitet werden.',
      )
    }
    // The same body for a missing and a wrong token: it tells the client only
    // that fetching the current token may help, nothing about the session.
    if (
      error.code === 'FST_CSRF_MISSING_SECRET' ||
      error.code === 'FST_CSRF_INVALID_TOKEN'
    )
      return sendError(reply, status, csrfInvalidCode)
    return sendError(
      reply,
      status,
      status === 429
        ? 'rate-limited'
        : status === 500
          ? 'server-error'
          : 'request-failed',
    )
  })

  const isPublicPageFallback = (request: FastifyRequest) =>
    config.nodeEnv === 'production' &&
    request.is404 &&
    isPageNavigation(request.method, request.url, request.headers.accept)

  const { sessionIsCurrent } = registerAuth(
    app,
    database,
    sessionSecret,
    isPublicPageFallback,
    config.sourceUrl,
    config.setupCode,
  )
  app.addHook('onResponse', async (request, reply) => {
    if (
      reply.statusCode >= 400 ||
      !['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)
    )
      return
    try {
      const path = requestPathname(request.url)
      if (
        path.startsWith('/api/') &&
        path !== '/api/calendar' &&
        !path.startsWith('/api/calendar/')
      )
        calendar.nudge()
    } catch {
      // Calendar scheduling must not affect the request.
    }
  })
  app.after(() =>
    registerSettingsRoutes(app, {
      aiSettings,
      sqlite: database.sqlite,
      now: options.now,
      onChange: () => analysisWorker.wake(),
      onResume: (documentId) => analysisWorker.resume(documentId),
      fetch: providerFetch,
    }),
  )
  app.after(() => registerHouseholdRoutes(app, database))
  // Questions about the letters; the rate limit needs the plugin first.
  app.after(() =>
    registerQuestionRoutes(app, {
      database,
      aiSettings,
      fetch: providerFetch,
      now: options.now,
      historyLimit: options.questionHistoryLimit,
    }),
  )
  guardLettersInTrash(app, database)
  // Larger page images for zooming the preview (#146).
  const largePages = createLargePages({
    sqlite: database.sqlite,
    archiveDir: config.archiveDir,
    render: options.largePages?.render ?? renderPage,
    limits: options.largePages?.limits,
    now: options.now,
    warn: (entry) => app.log.warn(entry),
  })
  app.addHook('onClose', () => largePages.stop())
  app.addHook('onReady', async () => {
    await largePages.prepare().catch((error: unknown) => {
      app.log.warn({ code: (error as { code?: unknown }).code })
    })
  })
  registerDocumentRoutes(
    app,
    database,
    config,
    () => aiSettings.isReady(),
    // "Erneut versuchen" and "Neu analysieren" start one letter by hand.
    (documentId) => analysisWorker.resume(documentId),
    () => aiSettings.hold() !== undefined,
    // A failed measurement lets the upload try; it reports its own error.
    (directory) => storage.roomForLetter(directory).catch(() => true),
    options.now,
    largePages,
    {
      matchesSettings: aiSettings.matchesSettings,
      wake: () => analysisWorker.wake(),
      withdraw: (documentIds) => analysisWorker.withdraw(documentIds),
      isSending: (documentId) => analysisWorker.isSending(documentId),
    },
    () => ingestion?.wakeTextRecognition(),
  )
  registerStorageRoutes(app, storage)
  registerBackupRoutes(app, backup)
  // The rate-limit plugin must be registered before it sees these routes.
  app.after(() => registerCalendarRoutes(app, calendar))
  registerContractRoutes(app, database, options.now)
  registerSenderRoutes(app, database, options.now)
  registerScannerRoutes(app, {
    store: scannerStore,
    sqlite: database.sqlite,
    sessionIsCurrent,
    activity: scannerActivity,
    hostKeys: loadKeys,
    legacyAvailable,
    listeningPort: () => (receiver?.running() ? sftpPort : undefined),
    disconnectAccount: (id) => receiver?.disconnectAccount(id),
    legacyFolder: config.scanLegacyDir !== undefined,
  })
  registerPaymentRoutes(app, database, options.now, () => aiSettings.isReady())
  const now = options.now ?? (() => new Date())
  registerFolderRoutes(app, database, now)
  registerHandFilingRoutes(app, database, now)
  registerFilingRuleRoutes(app, database, now)
  registerTrashRoutes(app, database, {
    archiveDir: config.archiveDir,
    now,
    onTrashed: (documentIds) => analysisWorker.withdraw(documentIds),
  })
  // Finishes interrupted deletions and empties the trash after 30 days (#81);
  // only where this process holds the archive (like ingestion).
  if (releaseArchiveLock && ingestionOptions?.enabled !== false)
    app.addHook('onListen', () => {
      // Shutting down already (e.g. while the SFTP receiver was starting).
      if (closing) return
      stopTrashSweeper = startTrashSweeper(
        () => sweepTrash(database, config.archiveDir, now(), app.log),
        app.log,
      )
    })
  registerNoteRoutes(app, database, now)
  registerTaskRoutes(app, database, now)

  // Signed-in only: it names files in the scan folders.
  app.get('/api/ingestion', { exposeHeadRoute: false }, (_request, reply) =>
    reply.send(
      ingestionStatusSchema.parse(
        ingestionStatus(
          database.db,
          ingestion,
          scannerActivity,
          config.scanLegacyDir !== undefined,
        ),
      ),
    ),
  )

  app.get(
    '/api/status',
    { config: { public: true }, exposeHeadRoute: false },
    (_request, reply) => {
      const databaseStatus = checkDatabase(database.sqlite)
      const response: StatusResponse = {
        status: databaseStatus.ok && databaseStatus.fts5 ? 'ok' : 'degraded',
        version: rootPackage.version,
        sourceUrl: config.sourceUrl,
        database: databaseStatus,
        analysisConfigured: (() => {
          try {
            return aiSettings.isReady()
          } catch {
            return false
          }
        })(),
        ingestionWorking: (() => {
          try {
            return ingestionWorking(ingestion)
          } catch {
            return false
          }
        })(),
        untrustedForwarding: proxyChecks.untrustedForwarding(),
      }
      return reply
        .header('Cache-Control', 'no-store')
        .send(statusResponseSchema.parse(response))
    },
  )

  if (config.nodeEnv === 'production') {
    const root = webRoot
    app.register(fastifyStatic, { root, serve: false })
    app.register(async (web) => {
      web.addHook('onRoute', (route) => {
        route.config = { ...route.config, public: true }
      })
      web.register(fastifyStatic, {
        root,
        wildcard: false,
        index: false,
        decorateReply: false,
      })
    })
  }

  app.setNotFoundHandler((request, reply) => {
    if (isPublicPageFallback(request)) {
      return reply.header('Vary', 'Accept').sendFile('index.html')
    }
    return sendError(reply, 404, 'page-not-found')
  })

  return app
}

function findErrorCode(error: unknown): string | undefined {
  for (let current = error; current instanceof Error; current = current.cause) {
    if ('code' in current && typeof current.code === 'string')
      return current.code
  }
  return undefined
}
