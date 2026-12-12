import {
  aiCostOverviewSchema,
  aiHoldRetrySchema,
  aiKeyCheckSchema,
  aiKeyDeleteQuerySchema,
  aiModelListSchema,
  aiKeyUpdateSchema,
  aiProviderParamsSchema,
  aiSettingsPatchSchema,
  aiSettingsSchema,
  analysisPolicyPatchSchema,
  type AiKeyCheck,
} from '@postfuchs/shared'
import { carriesFields, sendOutdatedPage } from '../outdated-page.js'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { analysisCostOverview } from '../analysis/costs.js'
import { sendError } from '../api-errors.js'
import type { openDatabase } from '../database.js'
import { checkProviderKey } from '../analysis/providers/index.js'
import type { ProviderFetch } from '../analysis/provider.js'
import { Secret } from '../config.js'
import type { AiSettingsStore } from './ai-settings.js'
import { createModelLists } from './model-list.js'

interface Options {
  aiSettings: AiSettingsStore
  sqlite: ReturnType<typeof openDatabase>['sqlite']
  now?: () => Date
  /** Called after a change, so waiting letters are analysed right away. */
  onChange: () => void
  /** Starts a letter by hand, even while the analysis is held. */
  onResume: (documentId: number) => void
  fetch?: ProviderFetch
}

export function checkMessage(
  result: AiKeyCheck['result'],
  model: string,
): string {
  switch (result) {
    case 'ok':
      return `Verbindung erfolgreich: Der Schlüssel gilt, und das Modell „${model}“ ist verfügbar. Ob genug Guthaben da ist, zeigt erst die erste Auswertung.`
    case 'model_missing':
      return `Der Schlüssel gilt, aber das Modell „${model}“ ist mit diesem Schlüssel nicht verfügbar. Bitte prüfe den Modellnamen.`
    case 'no_key':
      return 'Für diesen Anbieter ist noch kein Schlüssel hinterlegt.'
    case 'unreadable':
      return 'Der gespeicherte Schlüssel kann nicht mehr gelesen werden. Bitte trage ihn neu ein.'
    case 'no_permission':
      return 'Der Schlüssel darf die Modellangaben nicht abrufen, deshalb lässt er sich hier nicht prüfen. Ob er für die Auswertung reicht, zeigt erst der erste Brief.'
    case 'auth':
      return 'Der Anbieter hat den Schlüssel abgelehnt. Bitte prüfe, ob er vollständig kopiert wurde und noch gültig ist.'
    case 'billing':
      return 'Beim Anbieter ist das Guthaben aufgebraucht oder eine Ausgabengrenze erreicht, oder es fehlt ein Zahlungsmittel.'
    case 'rate_limit':
      return 'Der Anbieter nimmt gerade keine weiteren Anfragen an. Bitte versuche es in einigen Minuten erneut.'
    case 'network':
      return 'Der Anbieter ist nicht erreichbar. Bitte prüfe die Internetverbindung des Servers.'
    case 'server_error':
      return 'Der Anbieter meldet eine Störung. Bitte versuche es später erneut.'
    case 'unknown':
      return 'Die Verbindung konnte nicht geprüft werden.'
  }
}

export function registerSettingsRoutes(
  app: FastifyInstance,
  { aiSettings, sqlite, now, onChange, onResume, fetch }: Options,
) {
  // Settings belong to the whole household: every signed-in account may change
  // them (there are no roles), and each change records who made it.
  function accountId(request: FastifyRequest) {
    const id = request.account?.id
    if (id === undefined) throw new Error('Keine Anmeldung.')
    return id
  }

  function sendSettings(reply: FastifyReply) {
    return reply.send(aiSettingsSchema.parse(aiSettings.get()))
  }

  app.get('/api/settings/ai', (_request, reply) => sendSettings(reply))

  app.get('/api/settings/ai/costs', (_request, reply) =>
    reply.send(
      aiCostOverviewSchema.parse(analysisCostOverview(sqlite, now?.())),
    ),
  )

  // Pages from before the update saved these as a whole; that would bring
  // back values another tab has changed since.
  app.put('/api/settings/ai', (_request, reply) => sendOutdatedPage(reply))
  app.put('/api/settings/ai/analysis', (_request, reply) =>
    sendOutdatedPage(reply),
  )

  app.patch('/api/settings/ai', (request, reply) => {
    const parsed = aiSettingsPatchSchema.safeParse(request.body)
    if (!parsed.success) return sendError(reply, 400, 'invalid-input')
    aiSettings.update(accountId(request), parsed.data)
    onChange()
    return sendSettings(reply)
  })

  // Waiting time and automatic analysis (#170).
  app.patch('/api/settings/ai/analysis', (request, reply) => {
    const parsed = analysisPolicyPatchSchema.safeParse(request.body)
    if (!parsed.success) return sendError(reply, 400, 'invalid-input')
    const result = aiSettings.updatePolicy(accountId(request), parsed.data)
    if (!result.saved)
      return sendError(reply, 409, 'analysis-release-changed', {
        extra: { settings: aiSettingsSchema.parse(result.settings) },
      })
    onChange()
    return sendSettings(reply)
  })

  app.put('/api/settings/ai/keys/:provider', (request, reply) => {
    const params = aiProviderParamsSchema.safeParse(request.params)
    const body = aiKeyUpdateSchema.safeParse(request.body)
    // The fixed message never repeats the input, so a key cannot come back.
    if (!params.success || !body.success)
      return sendError(reply, 400, 'invalid-input')
    aiSettings.setKey(
      accountId(request),
      params.data.provider,
      new Secret(body.data.apiKey),
    )
    onChange()
    return sendSettings(reply)
  })

  app.delete('/api/settings/ai/keys/:provider', (request, reply) => {
    const params = aiProviderParamsSchema.safeParse(request.params)
    if (!params.success) return sendError(reply, 400, 'invalid-input')
    // A page from before the update names no key state (#297); its delete
    // could hit a key saved after the page was shown.
    if (!carriesFields(request.query, ['ifKey'])) return sendOutdatedPage(reply)
    const query = aiKeyDeleteQuerySchema.safeParse(request.query)
    if (!query.success) return sendError(reply, 400, 'invalid-input')
    const deleted = aiSettings.deleteKey(
      accountId(request),
      params.data.provider,
      query.data.ifKey,
    )
    if (!deleted.deleted)
      return sendError(reply, 409, 'ai-key-changed', {
        extra: { settings: aiSettingsSchema.parse(deleted.settings) },
      })
    onChange()
    return sendSettings(reply)
  })

  // A held analysis: the letter that caused it goes out once more. The page
  // names the hold it showed (#297): a click on an old hold sends nothing,
  // and a second click while the letter is on its way changes nothing.
  app.post(
    '/api/settings/ai/hold/retry',
    {
      config: {
        rateLimit: {
          max: 10,
          timeWindow: 60 * 1000,
          keyGenerator: (request) => `ai-hold|${String(request.account?.id)}`,
        },
      },
    },
    (request, reply) => {
      // A page from before #293 names the hold, but not its letter's state.
      if (!carriesFields(request.body, ['revision']))
        return sendOutdatedPage(reply)
      const body = aiHoldRetrySchema.safeParse(request.body)
      if (!body.success) return sendError(reply, 400, 'invalid-input')
      const retried = aiSettings.retryHeld(body.data.run, body.data.revision)
      if (retried.result === 'changed' || retried.result === 'not-released')
        return sendError(
          reply,
          409,
          retried.result === 'changed'
            ? 'analysis-hold-changed'
            : 'analysis-hold-not-released',
          { extra: { settings: aiSettingsSchema.parse(retried.settings) } },
        )
      if (retried.result === 'released') onResume(retried.documentId)
      return sendSettings(reply)
    },
  )

  const modelLists = createModelLists({ aiSettings, fetch })

  // Model names only: the key stays on the server, also for this request.
  app.get(
    '/api/settings/ai/models/:provider',
    {
      config: {
        // Answers come from a shared cache; this only stops a runaway page.
        rateLimit: {
          max: 30,
          timeWindow: 60 * 1000,
          keyGenerator: (request) => `ai-models|${String(request.account?.id)}`,
        },
      },
    },
    async (request, reply) => {
      const params = aiProviderParamsSchema.safeParse(request.params)
      if (!params.success) return sendError(reply, 400, 'invalid-input')
      return reply.send(
        aiModelListSchema.parse(await modelLists.get(params.data.provider)),
      )
    },
  )

  app.post(
    '/api/settings/ai/keys/:provider/check',
    {
      config: {
        // Each check is a request to the provider; a few per minute suffice.
        rateLimit: {
          max: 10,
          timeWindow: 60 * 1000,
          keyGenerator: (request) => `ai-check|${String(request.account?.id)}`,
        },
      },
    },
    async (request, reply) => {
      const params = aiProviderParamsSchema.safeParse(request.params)
      if (!params.success) return sendError(reply, 400, 'invalid-input')
      const resolved = aiSettings.resolve(params.data.provider)
      const result = resolved
        ? await checkProviderKey(resolved.provider, {
            apiKey: resolved.apiKey,
            model: resolved.model,
            fetch,
          })
        : aiSettings.keySource(params.data.provider) === 'unreadable'
          ? 'unreadable'
          : 'no_key'
      const model = resolved?.model ?? ''
      return reply.send(
        aiKeyCheckSchema.parse({
          result,
          ...(result === 'ok' || result === 'model_missing' ? { model } : {}),
          message: checkMessage(result, model),
        }),
      )
    },
  )
}
