import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Trans, useTranslation } from 'react-i18next'
import mascot from '@/assets/mascot.webp'
import { ExternalLink } from '@/components/external-link'
import { SettingsPageFrame } from '@/components/settings-layout'
import { Card, CardContent } from '@/components/ui/card'
import { sessionOptions } from '@/lib/api'
import { statusOptions } from '@/lib/status'

export function AboutPage() {
  const { t } = useTranslation('settings')
  const client = useQueryClient()
  const status = useQuery(statusOptions(client))
  const session = useQuery(sessionOptions(client))

  return (
    <SettingsPageFrame
      title={t('overview.sections.about.title')}
      aside={
        <Card>
          <CardContent className="grid gap-4 text-sm">
            <p className="text-muted-foreground">
              {status.data
                ? t('about.version', { version: status.data.version })
                : status.isPending
                  ? t('about.versionLoading')
                  : t('about.versionUnavailable')}
            </p>
            <p className="flex flex-wrap gap-x-4 gap-y-2">
              <ExternalLink href="https://www.gnu.org/licenses/agpl-3.0.html">
                {t('about.licenceLink')}
              </ExternalLink>
              {session.data && (
                <ExternalLink href={session.data.sourceUrl}>
                  {t('about.sourceLink')}
                </ExternalLink>
              )}
            </p>
            <p>
              <Trans
                t={t}
                i18nKey="about.donationLink"
                components={{
                  donateLink: (
                    <ExternalLink href="https://liberapay.com/Frank" />
                  ),
                }}
              />
            </p>
          </CardContent>
        </Card>
      }
    >
      <div className="grid items-start gap-6 sm:grid-cols-[10rem_minmax(0,1fr)]">
        {/* The fox moved here from the system status page (#287). */}
        <img
          src={mascot}
          width="400"
          height="438"
          alt={t('about.mascotAlt')}
          className="h-auto w-32 justify-self-center sm:w-40"
        />
        <div className="grid max-w-prose gap-4 leading-relaxed">
          <p>{t('about.licence')}</p>
          <p>{t('about.copyright')}</p>
          <p>{t('about.warranty')}</p>
          <p>{t('about.donation')}</p>
        </div>
      </div>
    </SettingsPageFrame>
  )
}
