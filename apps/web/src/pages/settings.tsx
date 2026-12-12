import {
  aiApiKeySchema,
  aiKeyCheckSchema,
  aiModelSchema,
  aiProviders,
  type AiSettingsPatch,
  analysisDelayMaxMinutes,
  analysisPolicyPatchSchema,
  analysisPolicySchema,
  recommendedAiModels,
  type AiKeyCheck,
  type AiProvider,
  type AiSettings,
  type AnalysisPolicyPatch,
} from '@postfuchs/shared'
import {
  useMutation,
  useQuery,
  useQueryClient,
  type MutateOptions,
} from '@tanstack/react-query'
import i18n from 'i18next'
import { Loader2Icon } from 'lucide-react'
import {
  useId,
  useRef,
  useState,
  type ReactNode,
  type SubmitEvent,
} from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { AnalysisHoldNotice } from '@/components/analysis-hold-notice'
import { FormError } from '@/components/auth-form'
import { HouseholdLanguageSetting } from '@/components/household-language-setting'
import { ExternalLink } from '@/components/external-link'
import { LeaveGuard } from '@/components/leave-guard'
import { useSaveNotice } from '@/components/save-notice'
import {
  DraftActions,
  PartFooter,
  SettingRow,
  SettingsPageFrame,
  SettingsPart,
} from '@/components/settings-layout'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import {
  aiCostOverviewOptions,
  aiModelListOptions,
  aiSettingsKey,
  aiSettingsOptions,
  formatChange,
  keyProblemText,
  missingKeyText,
  providerLinks,
  providerNames,
} from '@/lib/ai-settings'
import {
  aiWriteKeys,
  savedText,
  readSettings,
  UncertainWriteError,
  useAiSettingsState,
  useSendingValue,
  useWriting,
  writeFailureText,
  writeSettings,
  type AiSettingsState,
} from '@/lib/ai-settings-state'
import { isUnclear } from '@/lib/ai-settings-answers'
import { formatAnalysisCost } from '@/lib/analysis-cost'
import {
  ApiError,
  apiFetch,
  errorMessage,
  OutdatedResponseError,
  useCredentialMutation,
  parseResponse,
} from '@/lib/api'
import { formatDate } from '@/lib/documents'
import { formatLocale } from '@/lib/i18n'
import { inputIssueText } from '@/lib/input-issues'
import { sendWhenOnline } from '@/lib/offline-write'
import { keyCheckText } from '@/lib/server-texts'

/** How a model's name looks in the provider's overview, and how it does not. */
const modelNameExamples: Record<AiProvider, { id: string }> = {
  anthropic: { id: 'claude-opus-5-5' },
  openai: { id: 'gpt-6.2-sol' },
}

const recommendedModelNotes = {
  'claude-opus-5-5': 'model.notes.claudeOpus',
  'claude-sonnet-5-5': 'model.notes.claudeSonnet',
  'claude-haiku-5-5': 'model.notes.fast',
  'gpt-6.2-sol': 'model.notes.gptSol',
  'gpt-6.2-astra': 'model.notes.gptAstra',
  'gpt-6-luna': 'model.notes.fast',
} as const satisfies Record<
  (typeof recommendedAiModels)[AiProvider][number]['id'],
  string
>

/** The select's value for "enter another model"; never a valid model name. */
const otherModel = '(anderes Modell)'

/** The select's value while the saved model is unclear; never sent. */
// eslint-disable-next-line postfuchs/no-literal-text -- Internal select value, never shown.
const unclearModel = '(Stand unklar)'

/** The model itself or one of its dated snapshots (e.g. "-2026-10-01"). */
function isVersionOf(value: string, model: string) {
  return (
    value === model ||
    (value.startsWith(`${model}-`) &&
      /^\d{4}-\d{2}-\d{2}$/u.test(value.slice(model.length + 1)))
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const id = useId()
  return (
    <Card aria-labelledby={id}>
      <CardHeader>
        <CardTitle id={id}>{title}</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4">{children}</CardContent>
    </Card>
  )
}

function HouseholdLanguageSection() {
  const { t } = useTranslation('household')
  return (
    <Section title={t('section')}>
      <HouseholdLanguageSetting />
    </Section>
  )
}

function savedSettings(client: ReturnType<typeof useQueryClient>) {
  const saved = client.getQueryData<AiSettings>(aiSettingsKey)
  if (!saved) throw new ApiError(0, i18n.t('ai:settings.reloadAndRetry'))
  return saved
}

type WriteRequest = {
  path: string
  method: 'PATCH' | 'PUT' | 'DELETE'
  body?: unknown
}

/**
 * A write on the AI settings with a fixed value. Its key locks the control
 * while it runs, also after a page change; the answer is taken over by the
 * write itself, so it counts even if the page is left meanwhile (#297).
 * Offline it is refused at once and never sent later.
 */
function useSettingsWrite<T>(
  mutationKey: readonly unknown[],
  request: (value: T) => WriteRequest,
) {
  const client = useQueryClient()
  return useMutation({
    mutationKey: [...mutationKey],
    networkMode: 'always',
    retry: false,
    mutationFn: (value: T) =>
      sendWhenOnline(() => {
        const { path, ...options } = request(value)
        return writeSettings(client, path, options)
      }),
  })
}

/**
 * A control that saves on click (#297). The clicked value shows and locks the
 * control at once, in the same render as the click; the query cache tells
 * the page of the running write only a moment later. Across a page change
 * the write's key keeps it locked.
 */
function useInstantWrite<T>(
  mutationKey: readonly unknown[],
  request: (value: T) => WriteRequest,
) {
  const save = useSettingsWrite(mutationKey, request)
  const running = useWriting(mutationKey)
  const sendingValue = useSendingValue<T>(mutationKey)
  const [clicked, setClicked] = useState<{ value: T } | null>(null)
  const writing = running || clicked !== null
  const sending = sendingValue !== undefined ? sendingValue : clicked?.value

  function write(
    value: T,
    callbacks: Pick<
      MutateOptions<Awaited<ReturnType<typeof writeSettings>>, Error, T>,
      'onSuccess' | 'onError'
    >,
  ) {
    if (writing) return
    setClicked({ value })
    save.mutate(value, { ...callbacks, onSettled: () => setClicked(null) })
  }

  return { write, writing, sending }
}

const patchAnalysis = (body: AnalysisPolicyPatch): WriteRequest => ({
  path: '/api/settings/ai/analysis',
  method: 'PATCH',
  body: analysisPolicyPatchSchema.parse(body),
})

const patchSelection = (body: AiSettingsPatch): WriteRequest => ({
  path: '/api/settings/ai',
  method: 'PATCH',
  body,
})

/**
 * The note after a failed write. A refusal also says what still holds, but
 * only while the page shows a confirmed state, not while it is unclear.
 */
function failureText(
  client: ReturnType<typeof useQueryClient>,
  error: unknown,
  kept: (settings: AiSettings) => string,
) {
  const text = writeFailureText(error)
  const shown = client.getQueryData<AiSettings>(aiSettingsKey)
  if (
    error instanceof UncertainWriteError ||
    !shown ||
    isUnclear(client) ||
    client.getQueryState(aiSettingsKey)?.status !== 'success'
  )
    return text
  return i18n.t('ai:write.failureWithKept', { text, kept: kept(shown) })
}

/** "07.12., 14:02": when PostFuchs last confirmed the shown state. */
function confirmedAt(updatedAt: number) {
  return new Date(updatedAt).toLocaleString(formatLocale(), {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

/** Marks a control whose own write runs. */
function WriteNote({ checking }: { checking: boolean }) {
  const { t } = useTranslation('common')
  return (
    <span
      role="status"
      className="inline-flex items-center gap-2 text-sm text-muted-foreground"
    >
      <Loader2Icon aria-hidden="true" className="size-4 animate-spin" />
      {checking ? t('saveNotice.checking') : t('saveNotice.saving')}
    </span>
  )
}

function LastConfirmed({ children }: { children: ReactNode }) {
  const { t } = useTranslation('ai')
  return (
    <p className="text-sm text-muted-foreground">
      {t('write.lastConfirmed')} {children}
    </p>
  )
}

type DelayDraft = { value: string; whileOff: boolean }

function AnalysisPolicyForm({
  settings,
  state,
  updatedAt,
  draft,
  setDraft,
}: {
  settings: AiSettings
  state: AiSettingsState
  updatedAt: number
  draft: DelayDraft | null
  setDraft: (draft: DelayDraft | null) => void
}) {
  const { t } = useTranslation(['ai', 'common', 'errors'])
  const client = useQueryClient()
  const { notify } = useSaveNotice()
  const delayId = useId()
  const automaticId = useId()
  const { analysis: policy, automaticRelease: release } = settings
  const [approval, setApproval] = useState<{
    stamp: string
    anchor: HTMLInputElement
  } | null>(null)
  const [validation, setValidation] = useState<string | null>(null)
  const unclear = state === 'unclear'
  const delay = draft?.value ?? String(policy.delayMinutes)
  const dirty = delay !== String(policy.delayMinutes)
  const staleDraft = dirty && draft?.whileOff && policy.automatic
  const saveDelay = useSettingsWrite(aiWriteKeys.delay, patchAnalysis)
  const delayWriting = useWriting(aiWriteKeys.delay)
  const {
    write: saveAutomatic,
    writing: automaticWriting,
    sending: automaticSending,
  } = useInstantWrite(aiWriteKeys.automatic, patchAnalysis)
  const waitingText = release
    ? t('policy.waiting', { count: release.dueNow + release.dueLater })
    : t('policy.noneWaiting')
  const currentApproval =
    state === 'confirmed' &&
    approval !== null &&
    release?.stamp === approval.stamp
  // Never a promise the server has not confirmed: while unclear or checked,
  // nothing is chosen, so "An" and "Aus" can both be clicked (#297). Only a
  // click on its way shows its value; after a failed one the check decides.
  const automatic =
    state === 'checking'
      ? null
      : automaticWriting
        ? (automaticSending?.automatic ?? null)
        : unclear
          ? null
          : policy.automatic

  function chooseAutomatic(next: boolean, anchor: HTMLInputElement) {
    if (automaticWriting) return
    if (next && !policy.automatic && (dirty || delayWriting)) {
      notify('error', t('policy.saveDelayFirst'), anchor)
      return
    }
    if (next && release) {
      setApproval({ stamp: release.stamp, anchor })
      return
    }
    changeAutomatic(
      {
        automatic: next,
        ...(next && !policy.automatic && { ifRevision: settings.revision }),
      },
      anchor,
    )
  }

  function changeAutomatic(
    patch: AnalysisPolicyPatch,
    anchor: HTMLInputElement,
  ) {
    saveAutomatic(patch, {
      onSuccess: ({ answer, overtaken, unconfirmed }) =>
        notify(
          'ok',
          savedText(
            { overtaken, unconfirmed },
            answer.analysis.automatic
              ? t('policy.savedOn')
              : t('policy.savedOff'),
          ),
          anchor,
        ),
      onError: (error) =>
        notify(
          'error',
          failureText(client, error, (shown) =>
            shown.analysis.automatic ? t('policy.keptOn') : t('policy.keptOff'),
          ),
          anchor,
        ),
    })
  }

  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if ((!dirty && !unclear) || delayWriting || staleDraft) return
    const delayMinutes = delay === '' ? NaN : Number(delay)
    if (
      !analysisPolicySchema.shape.delayMinutes.safeParse(delayMinutes).success
    ) {
      setValidation(
        t('policy.delayValidation', { max: analysisDelayMaxMinutes }),
      )
      return
    }
    const anchor = event.nativeEvent.submitter
    setValidation(null)
    saveDelay.mutate(
      { delayMinutes, ...(!policy.automatic && { ifAutomatic: false }) },
      {
        onSuccess: ({ answer, overtaken, unconfirmed }) => {
          setDraft(null)
          notify(
            'ok',
            savedText(
              { overtaken, unconfirmed },
              t('policy.delaySaved', { count: answer.analysis.delayMinutes }),
            ),
            anchor,
          )
        },
        onError: (error) => notify('error', writeFailureText(error), anchor),
      },
    )
  }

  const statement =
    state === 'saving' ? (
      <p className="text-sm text-muted-foreground">
        {t('common:saveNotice.saving')}
      </p>
    ) : state === 'checking' ? (
      <p className="text-sm text-muted-foreground">{t('write.checking')}</p>
    ) : unclear ? (
      <p className="text-sm text-muted-foreground">{t('policy.unclear')}</p>
    ) : policy.automatic ? (
      <p className="text-sm text-muted-foreground">{t('policy.automaticOn')}</p>
    ) : (
      <p className="text-sm text-muted-foreground">
        {t('policy.automaticOff')}
      </p>
    )

  return (
    <Card aria-labelledby={`${delayId}-title`}>
      <CardHeader>
        <CardTitle id={`${delayId}-title`}>{t('policy.title')}</CardTitle>
      </CardHeader>
      <SettingsPart title={t('policy.automaticTitle')} saveMode="instant">
        <SettingRow
          label={t('policy.automaticLabel')}
          labelId={automaticId}
          hint={
            <div className="grid gap-1" id={`${automaticId}-hint`}>
              <p>{t('policy.automaticHint')}</p>
              {state === 'confirmed' && !policy.automatic && (
                <p>{waitingText}</p>
              )}
            </div>
          }
        >
          <div className="grid justify-items-start gap-2">
            <div
              role="radiogroup"
              aria-labelledby={automaticId}
              aria-describedby={`${automaticId}-hint`}
              className="flex flex-wrap gap-4"
            >
              {[
                { value: true, label: t('policy.on') },
                { value: false, label: t('policy.off') },
              ].map((option) => (
                <label
                  key={String(option.value)}
                  className="flex items-center gap-2 text-sm"
                >
                  <input
                    type="radio"
                    name={automaticId}
                    className="size-4 accent-primary"
                    checked={automatic === option.value}
                    aria-disabled={automaticWriting || undefined}
                    aria-busy={automaticWriting || undefined}
                    onChange={(event) =>
                      chooseAutomatic(option.value, event.currentTarget)
                    }
                  />
                  {option.label}
                </label>
              ))}
            </div>
            {automaticWriting && <WriteNote checking={state === 'checking'} />}
            {unclear && !automaticWriting && (
              <LastConfirmed>
                {t('write.confirmedAt', {
                  value: policy.automatic ? t('policy.on') : t('policy.off'),
                  date: confirmedAt(updatedAt),
                })}
              </LastConfirmed>
            )}
            {statement}
          </div>
        </SettingRow>
      </SettingsPart>
      <SettingsPart
        title={t('policy.delayTitle')}
        saveMode="button"
        dirty={dirty}
      >
        <form onSubmit={handleSubmit} noValidate>
          <SettingRow
            label={t('policy.delayLabel')}
            htmlFor={delayId}
            hint={
              <div id={`${delayId}-hint`} className="grid gap-1">
                <p>{t('policy.delayHint')}</p>
                <p>{t('policy.noDelay')}</p>
                {unclear && <p>{t('policy.delayLastConfirmed')}</p>}
              </div>
            }
          >
            <Input
              id={delayId}
              type="number"
              min={0}
              max={analysisDelayMaxMinutes}
              step={1}
              value={delay}
              disabled={delayWriting}
              aria-describedby={`${delayId}-hint`}
              onChange={(event) => {
                setDraft({
                  value: event.target.value,
                  whileOff: !policy.automatic,
                })
                setValidation(null)
              }}
            />
          </SettingRow>
          <PartFooter>
            <FormError
              message={staleDraft ? t('policy.delayWhileOff') : validation}
            />
            <DraftActions
              dirty={dirty}
              busy={delayWriting}
              disabled={staleDraft || (!dirty && !unclear)}
              discard={() => {
                setDraft(null)
                setValidation(null)
              }}
            />
          </PartFooter>
        </form>
      </SettingsPart>
      {approval && (
        <Dialog open onOpenChange={(open) => !open && setApproval(null)}>
          <DialogContent
            onCloseAutoFocus={(event) => {
              event.preventDefault()
              approval.anchor.focus()
            }}
          >
            <DialogTitle>{t('policy.confirmTitle')}</DialogTitle>
            {currentApproval ? (
              <>
                <DialogDescription>
                  {waitingText}
                  {release.dueNow > 0 && (
                    <span className="block">
                      {t('policy.dueNow', { count: release.dueNow })}
                    </span>
                  )}
                  {release.dueLater > 0 && (
                    <>
                      <span className="block">
                        {t('policy.dueLater', { count: release.dueLater })}
                      </span>
                      <span className="block">{t('policy.awaitingText')}</span>
                    </>
                  )}
                </DialogDescription>
                <p className="text-sm">
                  {policy.delayMinutes === 0
                    ? t('policy.noDelay')
                    : t('policy.delayFromArrival', {
                        count: policy.delayMinutes,
                      })}
                </p>
                <p className="text-sm">
                  {t('policy.releaseWarning', {
                    provider: providerNames[settings.activeProvider],
                  })}
                </p>
              </>
            ) : (
              <DialogDescription>
                {state === 'confirmed'
                  ? t('errors:analysis-release-changed')
                  : t('policy.unclear')}
              </DialogDescription>
            )}
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" onClick={() => setApproval(null)}>
                {t('common:actions.cancel')}
              </Button>
              <Button
                disabled={!currentApproval}
                onClick={() => {
                  setApproval(null)
                  changeAutomatic(
                    { automatic: true, ifWaiting: approval.stamp },
                    approval.anchor,
                  )
                }}
              >
                {t('policy.confirm')}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </Card>
  )
}

function ProviderFields({
  settings,
  state,
  updatedAt,
  drafts,
  setDraft,
}: {
  settings: AiSettings
  state: AiSettingsState
  updatedAt: number
  drafts: Record<AiProvider, string | null>
  setDraft: (provider: AiProvider, draft: string | null) => void
}) {
  const { t } = useTranslation('ai')
  const client = useQueryClient()
  const { notify } = useSaveNotice()
  const id = useId()
  const { write, writing, sending } = useInstantWrite(
    aiWriteKeys.provider,
    (next: AiProvider) => patchSelection({ activeProvider: next }),
  )
  const unclear = state === 'unclear'
  const value =
    state === 'checking'
      ? null
      : writing
        ? (sending ?? null)
        : unclear
          ? null
          : settings.activeProvider

  function change(next: AiProvider, anchor: Element | null) {
    write(next, {
      onSuccess: ({ answer, overtaken, unconfirmed }) =>
        notify(
          'ok',
          savedText(
            { overtaken, unconfirmed },
            t('providers.saved', {
              name: providerNames[answer.activeProvider],
            }),
          ),
          anchor,
        ),
      onError: (error) =>
        notify(
          'error',
          failureText(client, error, (shown) =>
            t('providers.kept', { name: providerNames[shown.activeProvider] }),
          ),
          anchor,
        ),
    })
  }

  return (
    <>
      <SettingsPart title={t('providers.title')} saveMode="instant">
        <SettingRow label={t('providers.label')} labelId={id}>
          <div className="grid gap-2" role="radiogroup" aria-labelledby={id}>
            {aiProviders.map((provider) => (
              <label key={provider} className="flex items-center gap-2 text-sm">
                <input
                  type="radio"
                  name={id}
                  value={provider}
                  checked={value === provider}
                  aria-disabled={writing || undefined}
                  aria-busy={writing || undefined}
                  onChange={(event) => change(provider, event.currentTarget)}
                  className="size-4 accent-primary"
                />
                {providerNames[provider]}
              </label>
            ))}
            {writing && <WriteNote checking={state === 'checking'} />}
            {unclear && !writing && (
              <LastConfirmed>
                {t('write.confirmedAt', {
                  value: providerNames[settings.activeProvider],
                  date: confirmedAt(updatedAt),
                })}
              </LastConfirmed>
            )}
          </div>
        </SettingRow>
        {aiProviders.map((provider) => (
          <ModelField
            key={provider}
            provider={provider}
            settings={settings}
            state={state}
            draft={drafts[provider]}
            setDraft={(draft) => setDraft(provider, draft)}
          />
        ))}
      </SettingsPart>
      {aiProviders.map((provider) => {
        const draft = drafts[provider]
        return draft === null ? null : (
          <CustomModel
            key={provider}
            provider={provider}
            draft={draft}
            setDraft={(value) => setDraft(provider, value)}
          />
        )
      })}
    </>
  )
}

function modelSavedText(provider: AiProvider, model: string) {
  return i18n.t('ai:model.saved', { name: providerNames[provider], model })
}

function CustomModel({
  provider,
  draft,
  setDraft,
}: {
  provider: AiProvider
  draft: string
  setDraft: (draft: string | null) => void
}) {
  const { t } = useTranslation('ai')
  const id = useId()
  const name = providerNames[provider]
  const save = useSettingsWrite(aiWriteKeys.model(provider), (model: string) =>
    patchSelection({ models: { [provider]: model } }),
  )
  const writing = useWriting(aiWriteKeys.model(provider))
  const { notify } = useSaveNotice()
  const [error, setError] = useState<string | null>(null)
  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (writing) return
    const parsed = aiModelSchema.safeParse(draft)
    if (!parsed.success) {
      setError(
        draft.trim() === ''
          ? t('model.enterName', { name })
          : inputIssueText(parsed.error.issues[0], t('settings.checkInput')),
      )
      return
    }
    setError(null)
    const anchor = event.nativeEvent.submitter
    save.mutate(parsed.data, {
      onSuccess: ({ answer, overtaken, unconfirmed }) => {
        notify(
          'ok',
          savedText(
            { overtaken, unconfirmed },
            modelSavedText(provider, answer.providers[provider].model),
          ),
          anchor,
        )
        setDraft(null)
      },
      onError: (error) => notify('error', writeFailureText(error), anchor),
    })
  }
  return (
    <SettingsPart
      title={t('model.customTitle', { name })}
      saveMode="button"
      dirty={draft !== ''}
    >
      <form onSubmit={handleSubmit} noValidate>
        <SettingRow
          label={t('model.nameLabel', { name })}
          htmlFor={id}
          hint={<p id={`${id}-hint`}>{t('model.customHint')}</p>}
        >
          <Input
            id={id}
            value={draft}
            disabled={writing}
            onChange={(event) => {
              setDraft(event.target.value)
              setError(null)
            }}
            autoComplete="off"
            spellCheck={false}
            placeholder={modelNameExamples[provider].id}
            aria-describedby={`${id}-hint`}
          />
        </SettingRow>
        <PartFooter>
          <FormError message={error} />
          <DraftActions
            dirty
            busy={writing}
            saveLabel={t('model.save')}
            discard={() => setDraft(null)}
          />
        </PartFooter>
      </form>
    </SettingsPart>
  )
}

function ModelField({
  provider,
  settings,
  state,
  draft,
  setDraft,
}: {
  provider: AiProvider
  settings: AiSettings
  state: AiSettingsState
  draft: string | null
  setDraft: (draft: string | null) => void
}) {
  const { t } = useTranslation('ai')
  const client = useQueryClient()
  const { notify } = useSaveNotice()
  const id = useId()
  const name = providerNames[provider]
  const { model, defaultModel, keySource, keyRevision } =
    settings.providers[provider]
  // The key's revision names it, also when two saves share a time; a
  // restart may bring another key from the server's environment (#297).
  const list = useQuery(
    aiModelListOptions(
      client,
      provider,
      `${keySource ?? 'none'}|${keyRevision}|${settings.served.boot}`,
    ),
  )
  const [choosingOther, setChoosingOther] = useState(false)
  const { write, writing, sending } = useInstantWrite(
    aiWriteKeys.model(provider),
    (next: string) => patchSelection({ models: { [provider]: next } }),
  )
  const unclear = state === 'unclear'
  // While unclear, no model is chosen, so every entry can be clicked (#297).
  const shown =
    state === 'checking'
      ? unclearModel
      : writing
        ? (sending ?? unclearModel)
        : unclear
          ? unclearModel
          : model
  const choice = choosingOther && draft !== null ? otherModel : shown

  function change(next: string, anchor: Element | null) {
    write(next, {
      onSuccess: ({ answer, overtaken, unconfirmed }) =>
        notify(
          'ok',
          savedText(
            { overtaken, unconfirmed },
            modelSavedText(provider, answer.providers[provider].model),
          ),
          anchor,
        ),
      onError: (error) =>
        notify(
          'error',
          failureText(client, error, (current) =>
            t('model.kept', { name, model: current.providers[provider].model }),
          ),
          anchor,
        ),
    })
  }

  const recommended = recommendedAiModels[provider]
  const isRecommended = (value: string) =>
    recommended.some((entry) => entry.id === value)
  // The provider's own list, once it is there and not empty.
  const offered =
    // After a failed reload the old list is no current offer any more.
    !list.isError && list.data?.problem === null && list.data.models.length > 0
      ? list.data.models
      : null
  const others = (offered ?? []).filter((value) => !isRecommended(value))
  // The saved model and the current choice stay selectable, even if no list
  // names them (any more), so the page always sends what it shows.
  const listed = (value: string) =>
    value === otherModel ||
    value === unclearModel ||
    isRecommended(value) ||
    others.includes(value)
  const extra = [...new Set([model, choice])].filter((value) => !listed(value))
  const label = (entry: (typeof recommended)[number]) =>
    [
      t('model.recommendedLabel', {
        id: entry.id,
        note: t(recommendedModelNotes[entry.id]),
      }),
      entry.id === defaultModel ? t('model.defaultMark') : '',
      offered && !offered.some((value) => isVersionOf(value, entry.id))
        ? t('model.notOfferedMark', { name })
        : '',
    ].join('')

  const listStatus = list.isPending
    ? t('model.list.loading', { name })
    : list.isError || list.data.problem === 'failed'
      ? t('model.list.failed', { name })
      : list.data.problem === 'no_key'
        ? t('model.list.noKey', { name })
        : list.data.problem === 'unreadable'
          ? t('model.list.unreadable')
          : list.data.problem === 'rejected'
            ? t('model.list.rejected', { name })
            : offered
              ? t('model.list.offered', { name })
              : t('model.list.empty', { name })
  const example = modelNameExamples[provider]

  return (
    <SettingRow label={t('model.label', { name })} htmlFor={id}>
      <div className="grid min-w-0 justify-items-start gap-2">
        <NativeSelect
          id={id}
          value={choice}
          aria-disabled={writing || undefined}
          aria-busy={writing || undefined}
          onChange={(event) => {
            if (writing) return
            const next = event.target.value
            if (next === unclearModel) return
            if (next === otherModel) {
              setChoosingOther(true)
              if (draft === null) setDraft('')
            } else {
              setChoosingOther(false)
              if (draft === '') setDraft(null)
              change(next, event.currentTarget)
            }
          }}
          aria-describedby={`${id}-status ${id}-hint`}
        >
          {choice === unclearModel && (
            <option value={unclearModel} disabled>
              {t('model.unclearChoice')}
            </option>
          )}
          <optgroup label={t('model.recommendedGroup')}>
            {recommended.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {label(entry)}
              </option>
            ))}
          </optgroup>
          {others.length > 0 && (
            <optgroup label={t('model.otherGroup', { name })}>
              {others.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </optgroup>
          )}
          {extra.length > 0 && (
            <optgroup label={t('model.savedGroup')}>
              {extra.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </optgroup>
          )}
          <option value={otherModel}>{t('model.otherChoice')}</option>
        </NativeSelect>
        {writing && <WriteNote checking={state === 'checking'} />}
        {unclear && !writing && <LastConfirmed>{model}</LastConfirmed>}
        <p
          id={`${id}-status`}
          role="status"
          className="text-sm text-muted-foreground"
        >
          {listStatus}
        </p>
        <p id={`${id}-hint`} className="text-sm text-muted-foreground">
          <Trans
            ns="ai"
            i18nKey="model.hint"
            values={{
              name,
              id: example.id,
              display: t(`model.exampleDisplay.${provider}`),
            }}
            components={{
              modelLink: <ExternalLink href={providerLinks[provider].models} />,
              pricingLink: (
                <ExternalLink href={providerLinks[provider].pricing} />
              ),
            }}
          />
        </p>
      </div>
    </SettingRow>
  )
}

function keyStatus(settings: AiSettings, provider: AiProvider) {
  const { keySource, keyHint } = settings.providers[provider]
  switch (keySource) {
    case 'settings':
      return i18n.t('ai:key.status.stored', { hint: keyHint ?? '' })
    case 'environment':
      return i18n.t('ai:key.status.environment')
    case 'unreadable':
      return i18n.t('ai:key.status.unreadable')
    default:
      return i18n.t('ai:key.status.missing')
  }
}

function keyPlaceholder(settings: AiSettings, provider: AiProvider) {
  const { keySource, keyHint } = settings.providers[provider]
  switch (keySource) {
    case 'settings':
      return i18n.t('ai:key.placeholder.stored', { hint: keyHint ?? '' })
    case 'unreadable':
      return i18n.t('ai:key.placeholder.unreadable')
    case 'environment':
      return i18n.t('ai:key.placeholder.environment')
    default:
      return i18n.t('ai:key.placeholder.missing')
  }
}

/**
 * What a key check is about. A restart can bring another key from the
 * server's environment without any other change, so the run counts, too.
 */
function keyCheckState(settings: AiSettings, provider: AiProvider) {
  const { model, keySource, keyRevision } = settings.providers[provider]
  return [model, keySource, keyRevision, settings.served.boot].join('\0')
}

function KeySection({
  provider,
  settings,
  state,
  dirty,
  setDirty,
}: {
  provider: AiProvider
  settings: AiSettings
  state: AiSettingsState
  dirty: boolean
  setDirty: (dirty: boolean) => void
}) {
  const { t } = useTranslation('ai')
  const client = useQueryClient()
  const { notify } = useSaveNotice()
  const keyId = useId()
  const formRef = useRef<HTMLFormElement>(null)
  const actionAnchor = useRef<HTMLButtonElement>(null)
  const name = providerNames[provider]
  const { keySource, keyChanged } = settings.providers[provider]
  const [error, setError] = useState<string | null>(null)
  // The kind of delete is fixed when the confirmation opens, so its text and
  // what the click sends never change while it is open (#297).
  const [confirmDelete, setConfirmDelete] = useState<number | 'any' | null>(
    null,
  )
  // Saved with an empty field: nothing was sent, the key stays. The note
  // belongs to the key it was about; after a change (also by another
  // account) or a restart (another key from the server's environment) it is
  // dropped.
  const keyState = [
    keySource ?? '',
    settings.providers[provider].keyRevision,
    settings.served.boot,
  ].join('\0')
  const [unchangedFor, setUnchangedFor] = useState<string | null>(null)
  const unchanged = unchangedFor === keyState
  // A result belongs to the key and model it checked; after a change (also
  // by another account) it is dropped.
  const checkedState = keyCheckState(settings, provider)
  const [checked, setCheck] = useState<(AiKeyCheck & { state: string }) | null>(
    null,
  )
  const check = checked?.state === checkedState ? checked : null
  const keyTransportWarningId = useId()
  const { protocol, hostname } = window.location
  const unencrypted =
    protocol === 'http:' &&
    hostname !== 'localhost' &&
    !/^127(?:[.][0-9]+){3}$/u.test(hostname) &&
    hostname !== '[::1]'
  const path = `/api/settings/ai/keys/${provider}`

  const save = useCredentialMutation(
    (apiKey: string) =>
      writeSettings(client, path, { method: 'PUT', body: { apiKey } }),
    { mutationKey: [...aiWriteKeys.saveKey(provider)] },
  )
  // A confirmed page names the key it showed, so the delete never hits a key
  // saved after it. Without a confirmed state it deletes whatever key is
  // stored, and says so before (#297).
  const remove = useSettingsWrite(
    aiWriteKeys.deleteKey(provider),
    (ifKey: number | 'any'): WriteRequest => ({
      path: `${path}?ifKey=${ifKey}`,
      method: 'DELETE',
    }),
  )
  const saving = useWriting(aiWriteKeys.saveKey(provider))
  const deleting = useWriting(aiWriteKeys.deleteKey(provider))
  const anyKey = state === 'checking' || state === 'unclear'
  const verify = useMutation<AiKeyCheck & { state: string }, Error>({
    mutationFn: async () => {
      const state = keyCheckState(savedSettings(client), provider)
      const result = parseResponse(
        aiKeyCheckSchema,
        await apiFetch(client, `${path}/check`, { method: 'POST' }),
      )
      return { ...result, state }
    },
    onSuccess: setCheck,
    onError: (error) =>
      notify('error', errorMessage(error), actionAnchor.current),
    onSettled: () => {
      actionAnchor.current = null
    },
  })

  function deleteKey(anchor: Element | null) {
    if (busy || confirmDelete === null) return
    remove.mutate(confirmDelete, {
      onSuccess: ({ overtaken, unconfirmed }) => {
        setConfirmDelete(null)
        setUnchangedFor(null)
        setCheck(null)
        save.reset()
        notify(
          'ok',
          savedText({ overtaken, unconfirmed }, t('key.deleted', { name })),
          anchor,
        )
      },
      onError: (error) => {
        // The confirmation named the key shown when it opened; after a
        // failure it is opened again on the state shown then.
        setConfirmDelete(null)
        notify('error', writeFailureText(error), anchor)
      },
    })
  }

  async function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const anchor = event.nativeEvent.submitter
    save.reset()
    setError(null)
    setUnchangedFor(null)
    setCheck(null)
    const form = event.currentTarget
    const input = new FormData(form).get('apiKey')
    // An empty field leaves the stored key as it is; deleting has its own button.
    if (typeof input !== 'string' || input.trim() === '') {
      // Only a readable key is worth keeping; an unreadable one needs a new key.
      if (keySource === 'settings' || keySource === 'environment')
        setUnchangedFor(keyState)
      else setError(t('key.enterKey'))
      return
    }
    const parsed = aiApiKeySchema.safeParse(input)
    if (!parsed.success) {
      setError(inputIssueText(parsed.error.issues[0], t('settings.checkInput')))
      return
    }
    try {
      const { overtaken, unconfirmed } = await save.submit(parsed.data)
      form.reset()
      setDirty(false)
      notify(
        'ok',
        savedText({ overtaken, unconfirmed }, t('key.saved', { name })),
        anchor,
      )
    } catch (saveError) {
      notify('error', writeFailureText(saveError), anchor)
    }
  }

  // Saving and deleting the key lock each other, also after a page change.
  // A running key check locks neither: its result only shows for the key it
  // checked (#297).
  const busy = saving || deleting
  // Without a confirmed state a key may be stored, whatever was shown last.
  const stored =
    keySource === 'settings' || keySource === 'unreadable' || anyKey
  // While the page checks its state, the running write has ended without
  // a usable answer.
  const status =
    state === 'checking'
      ? t('write.checking')
      : deleting
        ? t('key.deleting')
        : saving
          ? t('key.saving')
          : state === 'unclear'
            ? t('key.status.unclear')
            : keyStatus(settings, provider)

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('key.title', { name })}</CardTitle>
      </CardHeader>
      <SettingsPart title={t('key.storeTitle')} saveMode="button" dirty={dirty}>
        <SettingRow label={t('key.storedLabel')}>
          <div className="grid gap-1">
            <p className="text-sm font-medium wrap-anywhere">{status}</p>
            {keyChanged && (
              <p className="text-sm text-muted-foreground wrap-anywhere">
                {t('key.lastChanged', { change: formatChange(keyChanged) })}
                {state === 'unclear' && t('key.lastChangeUnclear')}
              </p>
            )}
          </div>
        </SettingRow>
        <form ref={formRef} onSubmit={handleSubmit} noValidate>
          {unencrypted && (
            <p
              id={keyTransportWarningId}
              className="rounded-md border border-destructive px-3 py-2 text-sm font-medium"
            >
              {t('key.unencrypted')}
            </p>
          )}
          <SettingRow
            label={stored ? t('key.newLabel') : t('key.label')}
            htmlFor={keyId}
            hint={
              <p>
                <Trans
                  ns="ai"
                  i18nKey="key.hint"
                  values={{ name }}
                  components={{
                    keyLink: (
                      <ExternalLink href={providerLinks[provider].keys} />
                    ),
                  }}
                />
                {keySource === 'settings' && !anyKey && t('key.leaveBlank')}
              </p>
            }
          >
            <Input
              id={keyId}
              name="apiKey"
              disabled={busy}
              onChange={(event) => {
                setDirty(event.target.value !== '')
                setError(null)
                setUnchangedFor(null)
              }}
              aria-describedby={unencrypted ? keyTransportWarningId : undefined}
              type="password"
              // "new-password" keeps browsers from filling in a saved login
              // password; the data attributes do the same for password managers.
              autoComplete="new-password"
              data-1p-ignore=""
              data-lpignore="true"
              data-bwignore=""
              spellCheck={false}
              placeholder={
                // No promise of a stored key the server has not confirmed.
                anyKey
                  ? t('key.placeholder.missing')
                  : keyPlaceholder(settings, provider)
              }
            />
          </SettingRow>
          <PartFooter>
            <FormError message={error} />
            {unchanged && (
              <p role="status" className="text-sm">
                {anyKey
                  ? t('key.unchanged.unclear')
                  : keySource === 'environment'
                    ? t('key.unchanged.environment')
                    : t('key.unchanged.stored')}
              </p>
            )}
            <DraftActions
              dirty={dirty}
              busy={saving}
              disabled={busy}
              saveLabel={stored ? t('key.replace') : t('key.save')}
              discard={() => {
                formRef.current?.reset()
                setDirty(false)
                setError(null)
                setUnchangedFor(null)
              }}
            />
          </PartFooter>
        </form>
        <PartFooter>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              title={t('key.check.hint')}
              busy={verify.isPending}
              busyLabel={t('key.check.running')}
              disabled={
                busy ||
                verify.isPending ||
                keySource === null ||
                keySource === 'unreadable'
              }
              onClick={(event) => {
                setCheck(null)
                actionAnchor.current = event.currentTarget
                verify.mutate()
              }}
            >
              {t('key.check.action')}
            </Button>
            {stored && confirmDelete === null && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => {
                  remove.reset()
                  setConfirmDelete(
                    anyKey ? 'any' : settings.providers[provider].keyRevision,
                  )
                }}
              >
                {t('key.delete.action')}
              </Button>
            )}
          </div>
          {/* A check result speaks for the key shown; without a confirmed
              state, or while it is saved or deleted, that key may be gone. */}
          {check &&
            !anyKey &&
            !busy &&
            (check.result === 'ok' ? (
              <p role="status" className="text-sm">
                <Badge variant="success">{keyCheckText(check)}</Badge>
              </p>
            ) : (
              <FormError message={keyCheckText(check)} />
            ))}
          {confirmDelete !== null && (
            <div className="grid gap-2">
              <p className="text-sm">
                {confirmDelete === 'any'
                  ? t('key.delete.any', { name })
                  : settings.providers[provider].environmentFallback
                    ? // Where letters go only matters for the provider in
                      // use, and only a confirmed state tells it.
                      anyKey || settings.activeProvider !== provider
                      ? t('key.delete.environment')
                      : settings.analysis.automatic
                        ? t('key.delete.environmentAutomatic', { name })
                        : t('key.delete.environmentManual', { name })
                    : t('key.delete.withoutFallback', { name })}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="destructive"
                  busy={deleting}
                  busyLabel={t('key.deleting')}
                  disabled={busy}
                  onClick={(event) => deleteKey(event.currentTarget)}
                >
                  {t('key.delete.confirm')}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={deleting}
                  onClick={() => setConfirmDelete(null)}
                >
                  {t('key.delete.cancel')}
                </Button>
              </div>
            </div>
          )}
        </PartFooter>
      </SettingsPart>
    </Card>
  )
}

const costMonths = new Map<string, Intl.DateTimeFormat>()

function costMonth() {
  const locale = formatLocale()
  let format = costMonths.get(locale)
  if (!format) {
    format = new Intl.DateTimeFormat(locale, {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    })
    costMonths.set(locale, format)
  }
  return format
}

function AnalysisCostsSection() {
  const { t } = useTranslation('ai')
  const client = useQueryClient()
  const overview = useQuery(aiCostOverviewOptions(client))

  return (
    <Section title={t('costs.title')}>
      {overview.isPending ? (
        <p role="status">{t('costs.loading')}</p>
      ) : overview.isError ? (
        <FormError message={errorMessage(overview.error)} />
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            {t('costs.hint', {
              date: formatDate(overview.data.priceListAsOf),
            })}
          </p>
          {overview.data.months.length === 0 ? (
            <p>{t('costs.empty')}</p>
          ) : (
            <table className="w-full table-fixed text-left text-sm wrap-anywhere">
              <thead>
                <tr className="border-b border-border align-top">
                  <th scope="col" className="py-2 pr-2">
                    {t('costs.month')}
                  </th>
                  {aiProviders.map((provider) => (
                    <th key={provider} scope="col" className="py-2 pr-2">
                      {providerNames[provider]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {overview.data.months.map(({ month, providers }) => (
                  <tr
                    key={month}
                    className="border-b border-border align-top last:border-0"
                  >
                    <th scope="row" className="py-2 pr-2 font-medium">
                      {costMonth().format(new Date(`${month}-01T00:00:00Z`))}
                    </th>
                    {aiProviders.map((provider) => {
                      const entry = providers.find(
                        (entry) => entry.provider === provider,
                      )
                      return (
                        <td key={provider} className="py-2 pr-2">
                          {entry ? formatAnalysisCost(entry.cost) : '–'}
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </Section>
  )
}

export function SettingsPage() {
  const { t } = useTranslation('ai')
  const client = useQueryClient()
  const settings = useQuery(aiSettingsOptions(client))
  const [delay, setDelay] = useState<DelayDraft | null>(null)
  const [models, setModels] = useState<Record<AiProvider, string | null>>({
    anthropic: null,
    openai: null,
  })
  const [keys, setKeys] = useState({ anthropic: false, openai: false })
  const dirty = Boolean(
    (delay !== null &&
      delay.value !== String(settings.data?.analysis.delayMinutes)) ||
    aiProviders.some((provider) => Boolean(models[provider]) || keys[provider]),
  )
  const state = useAiSettingsState(client)
  const confirmed = state === 'confirmed'
  const problem = settings.data
    ? keyProblemText(settings.data.keyProblem, settings.data.analysis.automatic)
    : null
  const [reading, setReading] = useState(false)
  // Reads the settings again: while unclear, and when the first read failed.
  const reload = (
    <div className="pt-1">
      <Button
        variant="outline"
        size="sm"
        busy={reading}
        busyLabel={t('settings.reading')}
        onClick={() => {
          if (reading) return
          setReading(true)
          readSettings(client)
            .catch(() => undefined)
            .finally(() => setReading(false))
        }}
      >
        {t('settings.reload')}
      </Button>
    </div>
  )

  return (
    <SettingsPageFrame
      title={t('settings.title')}
      aside={settings.data && <AnalysisCostsSection />}
    >
      <LeaveGuard dirty={dirty} />
      {settings.isPending && <p role="status">{t('settings.loading')}</p>}
      {settings.isError && !settings.data && (
        <>
          <FormError message={errorMessage(settings.error)} />
          {reload}
        </>
      )}
      {settings.data && (
        <>
          <Card aria-labelledby="ai-evaluation-title">
            <CardHeader>
              <CardTitle id="ai-evaluation-title">
                {t('settings.evaluation.title')}
              </CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4">
              {confirmed && !settings.data.analysisReady && (
                <Alert variant="destructive">
                  <AlertDescription>
                    <p>
                      {t('settings.evaluation.missingKey', {
                        message: missingKeyText(settings.data),
                        waiting:
                          settings.data.waitingDocuments > 0
                            ? t('settings.evaluation.waiting', {
                                count: settings.data.waitingDocuments,
                              })
                            : '',
                      })}
                    </p>
                  </AlertDescription>
                </Alert>
              )}
              {settings.data.analysisReady && settings.data.analysisHold && (
                <AnalysisHoldNotice
                  settings={settings.data}
                  state={state}
                  linkToSettings={false}
                />
              )}
              {confirmed && problem && !settings.data.analysisHold && (
                <Alert variant="destructive">
                  <AlertDescription>
                    <p>{problem}</p>
                  </AlertDescription>
                </Alert>
              )}
              {state === 'unclear' ? (
                <Alert variant="destructive">
                  <AlertTitle>{t('settings.unclearTitle')}</AlertTitle>
                  <AlertDescription>
                    <p>{t('settings.unclear')}</p>
                    {settings.error instanceof OutdatedResponseError && (
                      <p>{settings.error.message}</p>
                    )}
                    {reload}
                  </AlertDescription>
                </Alert>
              ) : (
                <Alert>
                  <AlertDescription>
                    <p>
                      {state === 'saving' ? (
                        t('settings.evaluation.saving')
                      ) : state === 'checking' ? (
                        t('settings.evaluation.checking')
                      ) : (
                        <Trans
                          ns="ai"
                          i18nKey="settings.evaluation.destination"
                          values={{
                            name: providerNames[settings.data.activeProvider],
                          }}
                          components={{ strong: <strong /> }}
                        />
                      )}{' '}
                      {t('settings.evaluation.scope')}
                    </p>
                  </AlertDescription>
                </Alert>
              )}
              {settings.data.changed && (
                <p className="text-sm text-muted-foreground wrap-anywhere">
                  {t('settings.lastSaved', {
                    change: formatChange(settings.data.changed),
                  })}
                  {state === 'unclear' && t('settings.lastSaveUnclear')}
                </p>
              )}
            </CardContent>
            <ProviderFields
              settings={settings.data}
              state={state}
              updatedAt={settings.dataUpdatedAt}
              drafts={models}
              setDraft={(provider, value) =>
                setModels((current) => ({ ...current, [provider]: value }))
              }
            />
          </Card>
          <AnalysisPolicyForm
            settings={settings.data}
            state={state}
            updatedAt={settings.dataUpdatedAt}
            draft={delay}
            setDraft={setDelay}
          />
          <HouseholdLanguageSection />
          {aiProviders.map((provider) => (
            <KeySection
              key={provider}
              provider={provider}
              settings={settings.data}
              state={state}
              dirty={keys[provider]}
              setDirty={(value) =>
                setKeys((current) => ({ ...current, [provider]: value }))
              }
            />
          ))}
        </>
      )}
    </SettingsPageFrame>
  )
}
