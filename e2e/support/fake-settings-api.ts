import {
  aiHoldRetrySchema,
  aiKeyDeleteQuerySchema,
  householdSettingsUpdateSchema,
  type AiModelList,
  type AiSettings,
  type AiSettingsPatch,
  type AnalysisPolicyPatch,
} from '@postfuchs/shared'
import type { Page } from '@playwright/test'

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

/** A stand-in for the settings API that remembers what the page saved. */
export async function fakeSettingsApi(
  page: Page,
  initial: Partial<AiSettings> = {},
  models: Record<string, AiModelList> = {},
) {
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
  // Like the server, every answer takes the next place in its order (#297).
  let seq = settings.served.seq
  const served = () => {
    seq += 1
    return { ...settings, served: { boot: settings.served.boot, seq } }
  }
  await page.route('**/api/settings/ai**', async (route) => {
    const request = route.request()
    const { pathname: path, searchParams } = new URL(request.url())
    if (request.method() === 'GET' && path === '/api/settings/ai/costs') {
      return route.fulfill({
        json: { currency: 'USD', priceListAsOf: '2026-11-28', months: [] },
      })
    }
    const listed = /^\/api\/settings\/ai\/models\/(\w+)$/u.exec(path)?.[1]
    if (listed !== undefined) {
      return route.fulfill({
        json: models[listed] ?? { models: [], problem: 'no_key' },
      })
    }
    if (path.endsWith('/check')) {
      // Only the request the server accepts gets the success answer.
      if (request.method() !== 'POST')
        return route.fulfill({
          status: 405,
          json: { message: 'Nicht erlaubt' },
        })
      saved.push({ check: path })
      return route.fulfill({
        json: {
          result: 'ok',
          message:
            'Verbindung erfolgreich: Der Schlüssel gilt, und das Modell „claude-opus-5-5“ ist verfügbar. Ob genug Guthaben da ist, zeigt erst die erste Auswertung.',
        },
      })
    }
    if (request.method() === 'POST' && path === '/api/settings/ai/hold/retry') {
      const body = aiHoldRetrySchema.safeParse(request.postDataJSON())
      if (!body.success) return route.fulfill({ status: 400 })
      // Another hold, or the same hold with its letter changed meanwhile
      // (#293): nothing is sent.
      if (
        settings.analysisHold?.run !== body.data.run ||
        settings.analysisHold.revision !== body.data.revision
      )
        return route.fulfill({
          status: 409,
          json: {
            message:
              'Der Stand der Analyse hat sich inzwischen geändert, deshalb hat PostFuchs keinen Brief geschickt. Sieh dir den neuen Stand an, bevor du es erneut versuchst.',
            settings: served(),
          },
        })
      // Like the real server: the letter is queued, the hold stays until
      // the provider accepts it. A hold already retrying releases nothing
      // again and only tells its state.
      if (!settings.analysisHold.retrying) {
        saved.push({ method: 'POST', path, body: body.data })
        settings = {
          ...settings,
          analysisHold: {
            ...settings.analysisHold,
            retrying: true,
            revision: settings.analysisHold.revision + 1,
          },
        }
      } else {
        // Like any click, it changes the state of the letter.
        settings = {
          ...settings,
          analysisHold: {
            ...settings.analysisHold,
            revision: settings.analysisHold.revision + 1,
          },
        }
      }
    }
    if (
      request.method() === 'PUT' &&
      (path === '/api/settings/ai' || path === '/api/settings/ai/analysis')
    )
      return route.fulfill({ status: 404 })
    if (request.method() === 'PATCH' && path === '/api/settings/ai') {
      const body = request.postDataJSON() as AiSettingsPatch
      saved.push({ method: request.method(), path, body })
      settings = {
        ...settings,
        revision: settings.revision + 1,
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
    }
    if (request.method() === 'PATCH' && path === '/api/settings/ai/analysis') {
      const body = request.postDataJSON() as AnalysisPolicyPatch
      saved.push({ method: request.method(), path, body })
      settings = {
        ...settings,
        revision: settings.revision + 1,
        analysis: { ...settings.analysis, ...body },
      }
    }
    const provider = /^\/api\/settings\/ai\/keys\/(\w+)$/u.exec(path)?.[1]
    if (
      request.method() === 'PUT' &&
      (provider === 'anthropic' || provider === 'openai')
    ) {
      saved.push(request.postDataJSON())
      const revision = settings.revision + 1
      settings = {
        ...settings,
        revision,
        // Like the server: only a key for the provider in use makes it ready.
        analysisReady:
          settings.activeProvider === provider ? true : settings.analysisReady,
        providers: {
          ...settings.providers,
          [provider]: {
            ...settings.providers[provider],
            keySource: 'settings',
            keyHint: 'K9L8',
            keyRevision: revision,
            keyChanged: {
              at: '2026-11-22T05:00:00.000Z',
              by: 'Einstellungen.Test',
            },
          },
        },
      }
    }
    if (
      request.method() === 'DELETE' &&
      (provider === 'anthropic' || provider === 'openai')
    ) {
      const key = settings.providers[provider]
      if (!searchParams.has('ifKey')) return route.fulfill({ status: 409 })
      const query = aiKeyDeleteQuerySchema.safeParse(
        Object.fromEntries(searchParams),
      )
      if (!query.success || searchParams.getAll('ifKey').length !== 1)
        return route.fulfill({ status: 400 })
      if (query.data.ifKey !== 'any' && query.data.ifKey !== key.keyRevision)
        return route.fulfill({
          status: 409,
          json: {
            message:
              'Der Schlüssel wurde inzwischen geändert, deshalb hat PostFuchs nichts gelöscht. Sieh dir den neuen Stand an und lösche ihn bei Bedarf noch einmal.',
            settings: served(),
          },
        })
      saved.push({ method: 'DELETE', path: `${path}?${searchParams}` })
      const revision = settings.revision + 1
      settings = {
        ...settings,
        revision,
        analysisReady:
          settings.activeProvider === provider
            ? key.environmentFallback
            : settings.analysisReady,
        providers: {
          ...settings.providers,
          [provider]: {
            ...key,
            keySource: key.environmentFallback ? 'environment' : null,
            keyHint: null,
            keyRevision: revision,
            keyChanged: {
              at: '2026-11-22T05:00:00.000Z',
              by: 'Einstellungen.Test',
            },
          },
        },
      }
    }
    return route.fulfill({ json: served() })
  })
  // The page also shows the household language (#133). It is shared by
  // every test, so the stand-in keeps its own and records what is saved.
  let language = 'de'
  await page.route('**/api/settings/household', async (route) => {
    const request = route.request()
    if (request.method() === 'PUT') {
      const body = householdSettingsUpdateSchema.safeParse(
        request.postDataJSON(),
      )
      if (!body.success) return route.fulfill({ status: 400 })
      saved.push({ household: body.data })
      language = body.data.language
    }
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
