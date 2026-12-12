import {
  aiHoldRetrySchema,
  aiKeyUpdateSchema,
  aiSettingsPatchSchema,
  analysisPolicyPatchSchema,
  householdSettingsUpdateSchema,
  type AiModelList,
  type AiSettings,
} from '@postfuchs/shared'
import type { Page, Route } from '@playwright/test'

export const presets = {
  anthropic: {
    model: 'claude-opus-5-5',
    defaultModel: 'claude-opus-5-5',
    keySource: null,
    environmentFallback: false,
    keyHint: null,
    keyChanged: null,
    keyRevision: 0,
  },
  openai: {
    model: 'gpt-6.2-sol',
    defaultModel: 'gpt-6.2-sol',
    keySource: null,
    environmentFallback: false,
    keyHint: null,
    keyChanged: null,
    keyRevision: 0,
  },
} as const

// Never forward a write that this scenario did not plan for.
async function unexpected(route: Route) {
  const request = route.request()
  await route.abort()
  throw new Error(
    `Unexpected request: ${request.method()} ${new URL(request.url()).pathname}`,
  )
}

const outdated = {
  status: 409,
  json: { code: 'outdated-page', message: 'Test response.' },
}
const invalid = {
  status: 400,
  json: { code: 'invalid-input', message: 'Test response.' },
}

/** A stand-in for the settings API that remembers what the page saved. */
export async function fakeSettingsApi(
  page: Page,
  initial: Partial<AiSettings> = {},
  {
    models = {},
    checks = ['ok'],
  }: {
    models?: Record<string, AiModelList>
    checks?: readonly ('ok' | 'model_missing' | 'network')[]
  } = {},
) {
  let checkIndex = 0
  let settings: AiSettings = {
    revision: 0,
    served: { boot: 'b1', seq: 1 },
    activeProvider: 'anthropic',
    analysis: { automatic: true, delayMinutes: 0 },
    analysisReady: false,
    waitingDocuments: 2,
    keyProblem: null,
    analysisHold: null,
    changed: null,
    providers: { ...presets },
    ...initial,
  }
  const saved: unknown[] = []
  function recordChange() {
    settings.revision += 1
    if (settings.automaticRelease) {
      settings.automaticRelease = {
        ...settings.automaticRelease,
        stamp: settings.revision.toString(16).padStart(64, '0'),
      }
    }
  }
  // Like the server, every answer takes the next place in its order (#297).
  let seq = settings.served.seq
  const served = () => {
    seq += 1
    return { ...settings, served: { boot: settings.served.boot, seq } }
  }
  await page.route('**/api/settings/ai**', async (route) => {
    const request = route.request()
    const { pathname: path } = new URL(request.url())
    if (request.method() === 'GET' && path === '/api/settings/ai')
      return route.fulfill({ json: served() })
    const conflict = (
      code: 'analysis-hold-changed' | 'analysis-release-changed',
    ) =>
      route.fulfill({
        status: 409,
        json: { code, message: 'Test response.', settings: served() },
      })
    if (request.method() === 'GET' && path === '/api/settings/ai/costs') {
      return route.fulfill({
        json: { currency: 'USD', priceListAsOf: '2026-11-28', months: [] },
      })
    }
    const listed = /^\/api\/settings\/ai\/models\/(anthropic|openai)$/u.exec(
      path,
    )?.[1]
    if (request.method() === 'GET' && listed !== undefined) {
      return route.fulfill({
        json: models[listed] ?? { models: [], problem: 'no_key' },
      })
    }
    const checked = /^\/api\/settings\/ai\/keys\/(\w+)\/check$/u.exec(path)?.[1]
    if (
      request.method() === 'POST' &&
      (checked === 'anthropic' || checked === 'openai')
    ) {
      const result = checks[checkIndex++]
      if (!result) return unexpected(route)
      saved.push({ check: path })
      return route.fulfill({
        json: {
          result,
          ...(result !== 'network' && {
            model: settings.providers[checked].model,
          }),
          message: 'Test response.',
        },
      })
    }
    if (request.method() === 'POST' && path === '/api/settings/ai/hold/retry') {
      const data: unknown = request.postDataJSON()
      if (!data || typeof data !== 'object' || !Object.hasOwn(data, 'revision'))
        return route.fulfill(outdated)
      const body = aiHoldRetrySchema.safeParse(data)
      if (!body.success) return route.fulfill(invalid)
      // Another hold, or the same hold with its letter changed meanwhile
      // (#293): nothing is sent.
      if (
        settings.analysisHold?.run !== body.data.run ||
        settings.analysisHold.revision !== body.data.revision
      )
        return conflict('analysis-hold-changed')
      // A retry already in flight counts the click but releases nothing more.
      if (!settings.analysisHold.retrying)
        saved.push({ method: 'POST', path, body: body.data })
      settings = {
        ...settings,
        analysisHold: {
          ...settings.analysisHold,
          retrying: true,
          revision: settings.analysisHold.revision + 1,
        },
      }
      return route.fulfill({ json: served() })
    }
    if (
      request.method() === 'PUT' &&
      (path === '/api/settings/ai' || path === '/api/settings/ai/analysis')
    )
      return route.fulfill(outdated)
    if (request.method() === 'PATCH' && path === '/api/settings/ai') {
      const patch = aiSettingsPatchSchema.safeParse(request.postDataJSON())
      if (!patch.success) return route.fulfill(invalid)
      const body = patch.data
      saved.push({ method: request.method(), path, body })
      recordChange()
      settings = {
        ...settings,
        activeProvider: body.activeProvider ?? settings.activeProvider,
        providers: {
          anthropic: {
            ...settings.providers.anthropic,
            model: body.models?.anthropic ?? settings.providers.anthropic.model,
          },
          openai: {
            ...settings.providers.openai,
            model: body.models?.openai ?? settings.providers.openai.model,
          },
        },
        changed: { at: '2026-11-22T05:00:00.000Z', by: 'Einstellungen.Test' },
      }
      return route.fulfill({ json: served() })
    }
    if (request.method() === 'PATCH' && path === '/api/settings/ai/analysis') {
      const patch = analysisPolicyPatchSchema.safeParse(request.postDataJSON())
      if (!patch.success) return route.fulfill(invalid)
      const { automatic, delayMinutes, ifWaiting, ifAutomatic } = patch.data
      if (
        (patch.data.ifRevision !== undefined &&
          patch.data.ifRevision !== settings.revision) ||
        (ifAutomatic !== undefined &&
          settings.analysis.automatic !== ifAutomatic) ||
        (automatic === true && ifWaiting !== settings.automaticRelease?.stamp)
      )
        return conflict('analysis-release-changed')
      saved.push({ method: request.method(), path, body: patch.data })
      recordChange()
      settings = {
        ...settings,
        analysis: {
          automatic: automatic ?? settings.analysis.automatic,
          delayMinutes: delayMinutes ?? settings.analysis.delayMinutes,
        },
      }
      if (settings.analysis.automatic) delete settings.automaticRelease
      return route.fulfill({ json: served() })
    }
    const provider = /^\/api\/settings\/ai\/keys\/(\w+)$/u.exec(path)?.[1]
    if (
      request.method() === 'PUT' &&
      (provider === 'anthropic' || provider === 'openai')
    ) {
      const body = aiKeyUpdateSchema.safeParse(request.postDataJSON())
      if (!body.success) return route.fulfill(invalid)
      saved.push(body.data)
      recordChange()
      settings = {
        ...settings,
        // Like the server: only a key for the provider in use makes it ready.
        analysisReady:
          settings.activeProvider === provider ? true : settings.analysisReady,
        providers: {
          ...settings.providers,
          [provider]: {
            ...settings.providers[provider],
            keySource: 'settings',
            keyHint: 'K9L8',
            keyRevision: settings.revision,
            keyChanged: {
              at: '2026-11-22T05:00:00.000Z',
              by: 'Einstellungen.Test',
            },
          },
        },
      }
      return route.fulfill({ json: served() })
    }
    return unexpected(route)
  })
  // The page also shows the household language (#133). It is shared by
  // every test, so the stand-in keeps its own and records what is saved.
  let language = 'de'
  await page.route('**/api/settings/household**', async (route) => {
    const request = route.request()
    if (new URL(request.url()).pathname !== '/api/settings/household')
      return unexpected(route)
    if (request.method() === 'PUT') {
      const body = householdSettingsUpdateSchema.safeParse(
        request.postDataJSON(),
      )
      if (!body.success) return route.fulfill(invalid)
      saved.push({ household: body.data })
      language = body.data.language
    } else if (request.method() !== 'GET') return unexpected(route)
    return route.fulfill({ json: { language } })
  })
  // Another tab trashes and restores the letter of the hold: the same hold,
  // a new state of its letter (#293).
  const changeHeldLetter = (revision: number) => {
    if (settings.analysisHold)
      settings = {
        ...settings,
        analysisHold: { ...settings.analysisHold, revision },
      }
  }
  // Not enumerable: the list still compares as the saved requests alone.
  Object.defineProperty(saved, 'changeHeldLetter', { value: changeHeldLetter })
  return saved as unknown[] & { changeHeldLetter: typeof changeHeldLetter }
}
