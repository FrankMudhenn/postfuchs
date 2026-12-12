import { aiHoldRetrySchema, type AiSettings } from '@postfuchs/shared'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import i18n from 'i18next'
import { CirclePause } from 'lucide-react'
import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { FormError } from '@/components/auth-form'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { analysisHoldText } from '@/lib/ai-settings'
import {
  aiHoldRetryKey,
  aiWriteKeys,
  useWriting,
  writeErrorMessage,
  writeSettings,
  type AiSettingsState,
} from '@/lib/ai-settings-state'
import { sendWhenOnline } from '@/lib/offline-write'

const noteMs = 20_000

/** Why "Erneut versuchen" is locked, or null when it may be clicked. */
function retryLock({
  state,
  changing,
  retrying,
}: {
  state: AiSettingsState
  changing: boolean
  retrying: boolean
}) {
  // The letter would still go to the provider or model being replaced.
  if (changing) return i18n.t('ai:hold.lock.changing')
  if (state === 'unclear') return i18n.t('ai:hold.lock.unclear')
  if (state !== 'confirmed') return i18n.t('ai:hold.lock.unconfirmed')
  if (retrying) return i18n.t('ai:hold.lock.retrying')
  return null
}

/**
 * Tells that the analysis is held (#64): why, in plain words, and what to do.
 * "Erneut versuchen" sends the letter that caused the hold once more; if the
 * provider accepts it, automatic analysis can resume when enabled.
 *
 * Shown in settings and above every page, with the same promises (#297):
 * only a confirmed state names the reason, and the click names the hold it
 * was made for, so the server refuses it for another one. It also names the
 * state of the hold's letter (#293): after trash and restore elsewhere the
 * server refuses it and answers with the new state for the next click.
 */
export function AnalysisHoldNotice({
  settings,
  state,
  linkToSettings,
}: {
  settings: AiSettings
  state: AiSettingsState
  linkToSettings: boolean
}) {
  const { t } = useTranslation(['ai', 'common'])
  const client = useQueryClient()
  // Refused offline at once; nothing is sent later.
  const retry = useMutation({
    mutationKey: aiHoldRetryKey,
    networkMode: 'always',
    retry: false,
    mutationFn: (shown: { run: number; revision: number }) =>
      sendWhenOnline(() =>
        writeSettings(
          client,
          '/api/settings/ai/hold/retry',
          { method: 'POST', body: aiHoldRetrySchema.parse(shown) },
          t('hold.retryOutcome'),
        ),
      ),
  })
  const sending = useWriting(aiHoldRetryKey)
  const providerWriting = useWriting(aiWriteKeys.provider)
  const modelWriting = useWriting(['ai-settings', 'model'])
  const changing = providerWriting || modelWriting
  // The note on the retry is short-lived: if that letter fails again, the
  // hold stays and the note must not claim it is still being sent.
  const { isSuccess, reset } = retry
  useEffect(() => {
    if (!isSuccess) return
    const timer = setTimeout(reset, noteMs)
    return () => clearTimeout(timer)
  }, [isSuccess, reset])
  const { automatic } = settings.analysis
  const text = analysisHoldText(settings, automatic)
  const hold = settings.analysisHold
  if (!text || !hold) return null
  const lock = retryLock({ state, changing, retrying: hold.retrying })
  // The note belongs to the hold it was sent for, and only while the server
  // says its letter is on its way: after an answer without success the same
  // hold stays, without "retrying" (#297). Only the hold counts: the click
  // itself raises the state of its letter.
  const confirmed = state === 'confirmed'
  // And only a confirmed state promises that it is on its way.
  const sent =
    confirmed &&
    retry.isSuccess &&
    retry.variables?.run === hold.run &&
    hold.retrying
  // Only a confirmed state names the hold and its reason.
  return (
    <Alert variant={confirmed ? 'destructive' : 'default'}>
      <CirclePause aria-hidden="true" />
      <AlertTitle>
        {confirmed ? t('hold.title') : t('hold.statusTitle')}
      </AlertTitle>
      <AlertDescription>
        <p>
          {confirmed
            ? text
            : state === 'unclear'
              ? t('hold.unclear')
              : t('hold.unconfirmed')}
        </p>
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <Button
            variant="outline"
            size="sm"
            busy={sending}
            busyLabel={t('hold.retrying')}
            disabled={lock !== null}
            onClick={() => {
              if (lock !== null || sending) return
              retry.mutate({ run: hold.run, revision: hold.revision })
            }}
          >
            {t('common:actions.retry')}
          </Button>
          {linkToSettings && (
            <Link
              to="/einstellungen/ki"
              className="font-medium text-primary underline"
            >
              {t('hold.goToSettings')}
            </Link>
          )}
        </div>
        {lock !== null && !sending && !sent && <p>{lock}</p>}
        {sent && (
          <p role="status">
            {automatic
              ? t('hold.resentAutomatically')
              : t('hold.resentManually')}
          </p>
        )}
        <FormError
          message={retry.isError ? writeErrorMessage(retry.error) : null}
        />
      </AlertDescription>
    </Alert>
  )
}
