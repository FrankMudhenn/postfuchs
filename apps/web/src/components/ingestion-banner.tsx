import { useQuery, useQueryClient } from '@tanstack/react-query'
import { MailWarning } from 'lucide-react'
import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { formatLocale } from '@/lib/i18n'
import {
  folderName,
  formatTime,
  ingestionOptions,
  problemText,
} from '@/lib/ingestion'

/**
 * Tells every signed-in page what keeps letters from coming in (#17): the
 * user does not read their post, so a letter must never lie unnoticed.
 */
export function IngestionBanner() {
  const { t } = useTranslation('inbox')
  const client = useQueryClient()
  const titleId = useId()
  const ingestion = useQuery(ingestionOptions(client))
  const status = ingestion.data
  // A failed refresh must not leave the page looking as if all were well.
  const loadProblem = !ingestion.isError
    ? null
    : status
      ? t('banner.refreshFailed')
      : t('banner.loadFailed')
  const problems = status?.problems ?? []
  const moreProblems = status?.moreProblems ?? 0
  if (!loadProblem && problems.length === 0 && moreProblems === 0) return null
  return (
    <div className="mx-auto max-w-page px-4 pt-3">
      <Alert role="region" aria-labelledby={titleId}>
        <MailWarning aria-hidden="true" />
        <AlertTitle id={titleId}>{t('banner.title')}</AlertTitle>
        <AlertDescription>
          {loadProblem && <p>{loadProblem}</p>}
          {problems.length > 0 && (
            <ul className="grid w-full gap-3">
              {problems.map((problem, index) => {
                const text = problemText(problem)
                return (
                  <li key={`${problem.kind}-${problem.folder}-${index}`}>
                    <p className="font-medium text-foreground">{text.title}</p>
                    {problem.fileName !== null && (
                      // Names come from the scan folder: plain text only.
                      <p className="wrap-anywhere">
                        {t('banner.fileInFolder', {
                          fileName: problem.fileName,
                          folder: folderName(problem.folder),
                        })}
                      </p>
                    )}
                    {problem.since !== null && (
                      <p>
                        {t('banner.since', { date: formatTime(problem.since) })}
                      </p>
                    )}
                    <p>{text.cause}</p>
                    <p>{text.action}</p>
                    {text.link && (
                      <Link
                        to={text.link.to}
                        className="font-medium text-primary underline"
                      >
                        {text.link.label}
                      </Link>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
          {moreProblems > 0 && (
            <p>
              {t('banner.moreProblems', {
                count: moreProblems,
                locale: formatLocale(),
              })}
            </p>
          )}
        </AlertDescription>
      </Alert>
    </div>
  )
}
