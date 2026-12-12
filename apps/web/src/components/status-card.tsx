import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Clock,
  Database,
  Inbox,
  Search,
  ShieldAlert,
  Sparkles,
  Tag,
  type LucideIcon,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { OutdatedResponseError } from '@/lib/api'
import { formatTime, ingestionOptions } from '@/lib/ingestion'
import { statusOptions } from '@/lib/status'

function StatusRow({
  icon: Icon,
  label,
  value,
}: {
  icon: LucideIcon
  label: string
  value: string
}) {
  return (
    <div className="flex items-center justify-between gap-3 border-t border-border py-3.5 text-sm">
      <dt className="flex min-w-0 items-center gap-2.5 text-muted-foreground">
        <Icon aria-hidden="true" className="size-4 shrink-0" />
        {label}
      </dt>
      <dd className="min-w-0 text-right font-semibold wrap-anywhere">
        {value}
      </dd>
    </div>
  )
}

export function StatusCard() {
  const { t } = useTranslation('settings')
  const client = useQueryClient()
  const { data, isPending, isError, error } = useQuery(statusOptions(client))
  const ingestion = useQuery(ingestionOptions(client))
  const lastIngestedAt = ingestion.data?.lastIngestedAt

  return (
    <Card aria-labelledby="status-heading">
      <CardHeader>
        <CardTitle id="status-heading">{t('status.overview')}</CardTitle>
        <div role="status">
          {isPending ? (
            <Badge variant="secondary">{t('status.loading')}</Badge>
          ) : isError ? (
            <Badge variant="destructive">{t('status.unreachable')}</Badge>
          ) : (
            <Badge variant={data.status === 'ok' ? 'success' : 'secondary'}>
              <span
                aria-hidden="true"
                className="size-1.5 shrink-0 rounded-full bg-current"
              />
              {data.status === 'ok'
                ? t('status.reachable')
                : t('status.limited')}
            </Badge>
          )}
        </div>
      </CardHeader>
      {isError ? (
        <CardContent>
          <p role="alert" className="text-sm text-muted-foreground">
            {/* After an update, say so instead of the general text (#102). */}
            {error instanceof OutdatedResponseError && error.updated
              ? error.message
              : t('status.loadError')}
          </p>
        </CardContent>
      ) : (
        data && (
          <CardContent>
            <dl className="grid gap-x-6 lg:grid-cols-2 2xl:grid-cols-3">
              <StatusRow
                icon={Tag}
                label={t('status.version')}
                value={data.version}
              />
              <StatusRow
                icon={Database}
                label={t('status.database')}
                value={
                  data.database.ok ? t('status.ok') : t('status.disrupted')
                }
              />
              <StatusRow
                icon={Search}
                label={t('status.fullTextSearch')}
                value={
                  data.database.fts5
                    ? t('status.available')
                    : t('status.unavailable')
                }
              />
              <StatusRow
                icon={Sparkles}
                label={t('status.analysisConfigured')}
                value={
                  data.analysisConfigured ? t('status.yes') : t('status.no')
                }
              />
              <StatusRow
                icon={Inbox}
                label={t('status.inbox')}
                value={
                  // The ingestion status is refreshed more often.
                  (ingestion.data?.working ?? data.ingestionWorking)
                    ? t('status.working')
                    : t('status.disrupted')
                }
              />
              {ingestion.data && (
                <StatusRow
                  icon={Clock}
                  label={t('status.lastLetterReceived')}
                  value={
                    lastIngestedAt
                      ? formatTime(lastIngestedAt)
                      : t('status.noLetterYet')
                  }
                />
              )}
              {data.untrustedForwarding > 0 && (
                <StatusRow
                  icon={ShieldAlert}
                  label={t('status.proxy')}
                  value={t('status.proxyDetailsIgnored')}
                />
              )}
            </dl>
            {data.untrustedForwarding > 0 && (
              // A proxy is in front of PostFuchs, but its address is missing
              // from POSTFUCHS_TRUSTED_PROXIES (#132).
              <p className="pt-3 text-sm text-muted-foreground">
                {t('status.proxyWarning')}
              </p>
            )}
          </CardContent>
        )
      )}
    </Card>
  )
}
