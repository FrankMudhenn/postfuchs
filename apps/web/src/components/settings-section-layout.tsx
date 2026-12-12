import { ArrowLeftIcon } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Link, Outlet } from 'react-router'
import { Button } from '@/components/ui/button'

export function SettingsSectionLayout() {
  const { t } = useTranslation('settings')
  return (
    <>
      <div className="mx-auto w-full max-w-page px-4 pt-4">
        <Button asChild variant="ghost" size="sm">
          <Link to="/einstellungen">
            <ArrowLeftIcon aria-hidden="true" />
            {t('layout.backToSettings')}
          </Link>
        </Button>
      </div>
      <Outlet />
    </>
  )
}
