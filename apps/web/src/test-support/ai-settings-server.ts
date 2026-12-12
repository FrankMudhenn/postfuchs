import {
  aiHoldRetrySchema,
  aiKeyDeleteQuerySchema,
  aiKeyUpdateSchema,
  aiProviderSchema,
  aiProviders,
  aiSettingsPatchSchema,
  aiSettingsSchema,
  analysisPolicyPatchSchema,
  householdSettingsUpdateSchema,
  type HouseholdLanguage,
  type AiCostOverview,
  type AiKeyCheck,
  type AiModelList,
  type AiProvider,
  type AiSettings,
} from '@postfuchs/shared'

interface Options {
  costs?: AiCostOverview
  models?: Partial<Record<AiProvider, AiModelList>>
  check?: Partial<Record<AiProvider, AiKeyCheck>>
}

interface RequestLog {
  method: string
  path: string
  body: unknown
}

interface Match {
  method?: string
  /** Includes the query string, if present. */
  path?: string | RegExp
}

type Failure = 'network' | 'network-after-processing' | 500

interface HeldRequest {
  process(): void
  respond(snapshot?: 'current-settings'): void
  fail(kind: Failure): void
}

const settingsPath = '/api/settings/ai'
const account = { id: 1, username: 'zora.test', displayName: 'Zora.Test' }
const invalidInput = 'Bitte überprüfe deine Eingaben.'
const outdatedPage = 'PostFuchs wurde aktualisiert. Bitte lade die Seite neu.'
const keyChanged =
  'Der Schlüssel wurde inzwischen geändert, deshalb hat PostFuchs nichts gelöscht. Sieh dir den neuen Stand an und lösche ihn bei Bedarf noch einmal.'
const holdChanged =
  'Der Stand der Analyse hat sich inzwischen geändert, deshalb hat PostFuchs keinen Brief geschickt. Sieh dir den neuen Stand an, bevor du es erneut versuchst.'

function error(status: number, message: string) {
  return Response.json({ message }, { status })
}

function matches(match: Match, { method, path }: RequestLog) {
  if (match.method !== undefined && match.method !== method) return false
  if (match.path instanceof RegExp) return new RegExp(match.path).test(path)
  return match.path === undefined || match.path === path
}

export function createAiSettingsServer(
  initial: AiSettings,
  { costs, models, check }: Options = {},
) {
  let state = aiSettingsSchema.parse(initial)
  let household: HouseholdLanguage = 'de'
  const requests: RequestLog[] = []
  const holds: { match: Match; attach: (request: HeldRequest) => void }[] = []

  // Like the server, every answer takes the next place in its order (#297).
  let seq = state.served.seq
  function served() {
    seq += 1
    return { ...state, served: { boot: state.served.boot, seq } }
  }

  function settingsResponse() {
    // Serialization here freezes the response at processing time.
    return Response.json(served())
  }

  // A refusal names the state it was decided on, as the server does (#297).
  function conflict(message: string) {
    return Response.json({ message, settings: served() }, { status: 409 })
  }

  function setReadiness() {
    const source = state.providers[state.activeProvider].keySource
    state.analysisReady = source === 'settings' || source === 'environment'
  }

  function recordChange(revision = state.revision + 1) {
    state.revision = revision
    if (state.automaticRelease)
      state.automaticRelease.stamp = revision.toString(16).padStart(64, '0')
    return { at: new Date().toISOString(), by: account.displayName }
  }

  function writeKey(provider: AiProvider, apiKey: string | null) {
    const entry = state.providers[provider]
    const hasFallback = provider === 'anthropic' && entry.environmentFallback
    entry.keyChanged = recordChange()
    entry.keyRevision = state.revision
    entry.keySource = hasFallback ? 'environment' : null
    if (apiKey !== null) entry.keySource = 'settings'
    entry.keyHint = apiKey?.slice(-4) ?? null
    setReadiness()
    return settingsResponse()
  }

  function route({ method, body }: RequestLog, url: URL): Response {
    const { pathname, searchParams } = url
    if (method === 'GET' && pathname === '/api/auth/session') {
      return Response.json({
        account,
        setupRequired: false,
        csrfToken: 'test-token',
        timeZone: 'Europe/Berlin',
        sourceUrl: 'https://example.org/mein-fork',
      })
    }
    if (method === 'GET' && pathname === settingsPath) return settingsResponse()
    // The same page shows the household language (#133).
    if (pathname === '/api/settings/household') {
      if (method === 'PUT') {
        const update = householdSettingsUpdateSchema.safeParse(body)
        if (!update.success) return error(400, invalidInput)
        household = update.data.language
      }
      if (method === 'GET' || method === 'PUT')
        return Response.json({ language: household })
    }
    if (method === 'GET' && pathname === settingsPath + '/costs') {
      return Response.json(
        costs ?? { currency: 'USD', priceListAsOf: '2026-11-28', months: [] },
      )
    }
    if (method === 'PATCH' && pathname === settingsPath) {
      const patch = aiSettingsPatchSchema.safeParse(body)
      if (!patch.success) return error(400, invalidInput)
      state.activeProvider = patch.data.activeProvider ?? state.activeProvider
      for (const provider of aiProviders) {
        const model = patch.data.models?.[provider]
        if (model !== undefined) state.providers[provider].model = model
      }
      state.changed = recordChange()
      setReadiness()
      return settingsResponse()
    }
    if (method === 'PATCH' && pathname === settingsPath + '/analysis') {
      const patch = analysisPolicyPatchSchema.safeParse(body)
      if (!patch.success) return error(400, invalidInput)
      const { automatic, delayMinutes, ifWaiting, ifAutomatic } = patch.data
      if (
        (patch.data.ifRevision !== undefined &&
          patch.data.ifRevision !== state.revision) ||
        (ifAutomatic !== undefined &&
          state.analysis.automatic !== ifAutomatic) ||
        (automatic === true && ifWaiting !== state.automaticRelease?.stamp)
      )
        return Response.json(
          {
            code: 'analysis-release-changed',
            message: 'Der Stand hat sich geändert.',
            settings: served(),
          },
          { status: 409 },
        )
      if (automatic !== undefined) state.analysis.automatic = automatic
      if (delayMinutes !== undefined) state.analysis.delayMinutes = delayMinutes
      if (state.analysis.automatic) delete state.automaticRelease
      state.changed = recordChange()
      return settingsResponse()
    }
    if (method === 'POST' && pathname === settingsPath + '/hold/retry') {
      if (
        typeof body !== 'object' ||
        body === null ||
        !Object.hasOwn(body, 'revision')
      )
        return error(409, outdatedPage)
      const retry = aiHoldRetrySchema.safeParse(body)
      if (!retry.success) return error(400, invalidInput)
      const hold = state.analysisHold
      // Another hold, or the same hold with its letter changed meanwhile
      // (#293): nothing is sent.
      if (hold?.run !== retry.data.run || hold.revision !== retry.data.revision)
        return conflict(holdChanged)
      hold.retrying = true
      // Like any click, it changes the letter's state.
      hold.revision += 1
      return settingsResponse()
    }

    const modelList = /^\/api\/settings\/ai\/models\/([^/]+)$/u.exec(pathname)
    if (method === 'GET' && modelList) {
      const provider = aiProviderSchema.safeParse(modelList[1])
      if (!provider.success) return error(400, invalidInput)
      return Response.json(
        models?.[provider.data] ?? { models: [], problem: null },
      )
    }

    const key = /^\/api\/settings\/ai\/keys\/([^/]+)(\/check)?$/u.exec(pathname)
    if (key && key[2] && method === 'POST') {
      const provider = aiProviderSchema.safeParse(key[1])
      if (!provider.success) return error(400, invalidInput)
      return Response.json(
        check?.[provider.data] ?? {
          result: 'no_key',
          message: 'Für diesen Anbieter ist noch kein Schlüssel hinterlegt.',
        },
      )
    }
    if (key && !key[2] && (method === 'PUT' || method === 'DELETE')) {
      const provider = aiProviderSchema.safeParse(key[1])
      if (!provider.success) return error(400, invalidInput)
      if (method === 'PUT') {
        const parsed = aiKeyUpdateSchema.safeParse(body)
        if (!parsed.success) return error(400, invalidInput)
        return writeKey(provider.data, parsed.data.apiKey)
      }
      if (!searchParams.has('ifKey')) return error(409, outdatedPage)
      const query = aiKeyDeleteQuerySchema.safeParse(
        Object.fromEntries(searchParams),
      )
      if (!query.success || searchParams.getAll('ifKey').length !== 1)
        return error(400, invalidInput)
      const { ifKey } = query.data
      if (
        ifKey !== 'any' &&
        ifKey !== state.providers[provider.data].keyRevision
      )
        return conflict(keyChanged)
      return writeKey(provider.data, null)
    }
    return error(404, 'Nicht gefunden')
  }

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), 'https://example.test')
    const request = {
      method: (init?.method ?? 'GET').toUpperCase(),
      path: url.pathname + url.search,
      body:
        init?.body == null
          ? undefined
          : (JSON.parse(String(init.body)) as unknown),
    }
    requests.push(request)

    const index = holds.findIndex(({ match }) => matches(match, request))
    const held = holds[index]
    const signal = init?.signal
    const abortError = () => new DOMException('Aborted', 'AbortError')
    if (!held) {
      if (signal?.aborted) throw abortError()
      return route(request, url)
    }

    holds.splice(index, 1)
    return new Promise<Response>((resolve, reject) => {
      let response: Response | undefined
      let settled = false
      function finish() {
        settled = true
        signal?.removeEventListener('abort', abort)
      }
      function abort() {
        finish()
        reject(abortError())
      }
      function prepareResponse() {
        return (response ??= route(request, url))
      }
      held.attach({
        process() {
          if (!settled) prepareResponse()
        },
        respond(snapshot) {
          if (settled) return
          const processed = prepareResponse()
          // A write can read the reply after another tab made a change.
          const answer =
            snapshot === 'current-settings' && processed.ok
              ? settingsResponse()
              : processed
          finish()
          resolve(answer)
        },
        fail(kind) {
          if (settled) return
          if (kind === 'network-after-processing') prepareResponse()
          finish()
          if (kind === 500) resolve(error(500, 'Interner Fehler'))
          else reject(new TypeError('Failed to fetch'))
        },
      })
      if (signal?.aborted) abort()
      else signal?.addEventListener('abort', abort, { once: true })
    })
  }

  return {
    fetch,
    requests,
    get state() {
      return aiSettingsSchema.parse(state)
    },
    hold(match: Match) {
      let request: HeldRequest | undefined
      const arrived = new Promise<void>((resolve) => {
        holds.push({
          match,
          attach(held) {
            request = held
            resolve()
          },
        })
      })
      function arrivedRequest() {
        if (!request)
          throw new Error('Wait for arrived before controlling the request.')
        return request
      }
      return {
        arrived,
        process: () => arrivedRequest().process(),
        respond: (snapshot?: 'current-settings') =>
          arrivedRequest().respond(snapshot),
        fail: (kind: Failure) => arrivedRequest().fail(kind),
      }
    },
    change(update: (draft: AiSettings) => AiSettings | void) {
      const draft = aiSettingsSchema.parse(state)
      const revision = state.revision + 1
      state = aiSettingsSchema.parse(update(draft) ?? draft)
      recordChange(revision)
    },
    setHold(hold: AiSettings['analysisHold']) {
      state = aiSettingsSchema.parse({ ...state, analysisHold: hold })
    },
    setState(partial: Partial<AiSettings>) {
      const previous = state.revision
      state = aiSettingsSchema.parse({ ...state, ...partial })
      if (state.revision !== previous) recordChange(state.revision)
    },
  }
}
