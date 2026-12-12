import { useTranslation } from 'react-i18next'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { KeyRound } from 'lucide-react'
import { Link, useLocation } from 'react-router'
import { AnalysisHoldNotice } from '@/components/analysis-hold-notice'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { aiSettingsOptions, providerNames } from '@/lib/ai-settings'
import { useAiSettingsState } from '@/lib/ai-settings-state'

/**
 * Tells every signed-in page that letters wait until a key is set, that the
 * analysis is held (#64), or that letters failed on the key.
 */
export function AnalysisBanner() {
  const { t } = useTranslation('letter')

  const client = useQueryClient()
  const { pathname } = useLocation()
  const settings = useQuery(aiSettingsOptions(client))
  const state = useAiSettingsState(client)
  // The settings page explains it itself.
  if (!settings.data || pathname === '/einstellungen/ki') return null
  // After a failed read the key may have changed: no claim about it until
  // the state is known again (#297).
  const known = state !== 'unclear' && state !== 'checking'
  const { keyProblem, analysis } = settings.data
  const reasonKeys = {
    auth: 'analysisBanner.keyRejected',
    billing: 'analysisBanner.noCredit',
    model_unavailable: 'analysisBanner.noModel',
  } as const
  const problem = keyProblem
    ? t('analysisBanner.keyFailure', {
        count: keyProblem.documents,
        reason: t(reasonKeys[keyProblem.code]),
        next: t(
          analysis.automatic
            ? 'analysisBanner.retryAutomatic'
            : 'analysisBanner.retryManual',
        ),
      })
    : null
  if (settings.data.analysisReady) {
    // A held analysis comes first: nothing goes out until it is resolved.
    if (settings.data.analysisHold)
      return (
        <div className="mx-auto max-w-page px-4 pt-3">
          <AnalysisHoldNotice
            settings={settings.data}
            state={state}
            linkToSettings
          />
        </div>
      )
    if (!problem || !known) return null
    return (
      <div className="mx-auto max-w-page px-4 pt-3">
        <Alert>
          <KeyRound aria-hidden="true" />
          <AlertTitle>{t('analysisBanner.keyProblem')}</AlertTitle>
          <AlertDescription>
            <p>{problem}</p>
            <Link
              to="/einstellungen/ki"
              className="font-medium text-primary underline"
            >
              {t('analysisBanner.settings')}
            </Link>
          </AlertDescription>
        </Alert>
      </div>
    )
  }
  if (!known) return null
  const { waitingDocuments, activeProvider, providers } = settings.data
  const provider = providerNames[activeProvider]
  const reason = t(
    providers[activeProvider].keySource === 'unreadable'
      ? 'analysisBanner.unreadableKey'
      : 'analysisBanner.noKey',
    { provider },
  )
  return (
    <div className="mx-auto max-w-page px-4 pt-3">
      <Alert>
        <KeyRound aria-hidden="true" />
        <AlertTitle>{t('analysisBanner.missingKey')}</AlertTitle>
        <AlertDescription>
          <p>
            {waitingDocuments > 0
              ? t('analysisBanner.lettersWaiting', {
                  count: waitingDocuments,
                  reason,
                })
              : t('analysisBanner.noLettersWaiting', { reason })}
          </p>
          <Link
            to="/einstellungen/ki"
            className="font-medium text-primary underline"
          >
            {t('analysisBanner.settings')}
          </Link>
        </AlertDescription>
      </Alert>
    </div>
  )
}
