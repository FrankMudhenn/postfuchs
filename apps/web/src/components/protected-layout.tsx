import type { SessionResponse } from '@postfuchs/shared'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  ArchiveIcon,
  BuildingIcon,
  FileSignatureIcon,
  ListTodoIcon,
  MessageCircleQuestionMarkIcon,
  SettingsIcon,
  UserIcon,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Link, Navigate, NavLink, Outlet, useLocation } from 'react-router'
import headerFox from '@/assets/header-fox.webp'
import { FormError } from '@/components/auth-form'
import { PageHelpButton } from '@/components/page-help'
import { StatusBanners } from '@/components/status-banners'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { useAccountLanguage } from '@/lib/account-language'
import { apiFetch, errorMessage, signOutOfflineMessage } from '@/lib/api'
import { sendWhenOnline } from '@/lib/offline-write'
import { useUpdateNotice } from '@/lib/app-update'
import {
  SettingsWarningsContext,
  settingsLabel,
  useSettingsWarningsQuery,
} from '@/lib/settings-warnings'

export function RequireAuth({ session }: { session: SessionResponse }) {
  const { pathname, search, hash } = useLocation()
  if (session.setupRequired) return <Navigate to="/einrichten" replace />
  if (!session.account) {
    return (
      <Navigate
        to="/anmelden"
        state={{ returnTo: { pathname, search, hash } }}
        replace
      />
    )
  }
  return <Outlet />
}

const sections = [
  {
    to: '/zu-erledigen',
    labelKey: 'navigation.toDo',
    icon: ListTodoIcon,
  },
  { to: '/ablage', labelKey: 'navigation.archive', icon: ArchiveIcon },
  {
    to: '/vertraege',
    labelKey: 'navigation.contracts',
    icon: FileSignatureIcon,
  },
  { to: '/absender', labelKey: 'navigation.senders', icon: BuildingIcon },
  {
    to: '/fragen',
    labelKey: 'navigation.questions',
    icon: MessageCircleQuestionMarkIcon,
  },
] as const

export function UnencryptedConnectionNotice({
  location = window.location,
}: {
  location?: Pick<Location, 'protocol' | 'hostname'>
}) {
  const { t } = useTranslation()
  const { protocol } = location
  const hostname = location.hostname.replace(/\.$/u, '')
  if (
    protocol !== 'http:' ||
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === '[::1]' ||
    /^\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]$/u.test(hostname) ||
    /^127(?:\.\d{1,3}){3}$/u.test(hostname)
  )
    return null

  return (
    <div className="mx-auto max-w-page px-4 pt-3">
      <Alert variant="destructive">
        <AlertDescription>{t('header.unencryptedConnection')}</AlertDescription>
      </Alert>
    </div>
  )
}

export function ProtectedLayout({
  account,
}: {
  account: SessionResponse['account']
}) {
  const { t } = useTranslation()
  const client = useQueryClient()
  const accountLanguage = useAccountLanguage(account?.id ?? null)
  const warnings = useSettingsWarningsQuery()
  const hasUpdate = useUpdateNotice() !== 'none'
  const logout = useMutation({
    // Offline nothing is held back: a sign-out sent later would end the
    // session without the user seeing it.
    networkMode: 'always',
    mutationFn: () =>
      sendWhenOnline(
        () => apiFetch(client, '/api/auth/logout', { method: 'POST' }),
        signOutOfflineMessage(),
      ),
  })

  // One navigation for all widths, in the header that scrolls away with the
  // page: nothing floats over the content (#129). On phones the sections take
  // a second row of the header, as icons with a short label.
  return (
    <>
      <header className="border-b border-border bg-card">
        <div className="mx-auto flex max-w-page flex-wrap items-center gap-x-2 gap-y-1 px-4 py-2">
          <Link
            to="/"
            className="mr-auto flex items-center gap-2 font-semibold md:mr-4"
          >
            {/* No taller than the buttons beside it, so the header keeps its height. */}
            <img
              src={headerFox}
              width="28"
              height="28"
              alt=""
              className="size-7 shrink-0"
            />
            <span>
              Post<span className="text-primary">Fuchs</span>
            </span>
          </Link>
          <nav
            aria-label={t('navigation.label')}
            className="order-last w-full md:order-none md:mr-auto md:w-auto"
          >
            {/* Five sections fit a 320 px phone: each takes the width of its
                label plus an even share of the rest. Should the labels not
                fit (another language, larger text), they are cut short
                rather than letting the page scroll sideways. */}
            <ul className="flex justify-between md:items-center md:justify-start md:gap-1">
              {sections.map(({ to, labelKey, icon: Icon }) => (
                <li key={to} className="min-w-0 flex-auto md:flex-none">
                  <NavLink
                    to={to}
                    className="flex flex-col items-center gap-0.5 rounded-md px-0.5 py-1.5 text-xs whitespace-nowrap text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring aria-[current=page]:font-semibold aria-[current=page]:text-primary md:flex-row md:gap-2 md:px-3 md:text-sm md:text-foreground md:aria-[current=page]:bg-secondary md:aria-[current=page]:text-foreground"
                  >
                    <Icon className="size-5 md:size-4" aria-hidden="true" />
                    <span className="max-w-full truncate">{t(labelKey)}</span>
                  </NavLink>
                </li>
              ))}
            </ul>
          </nav>
          <PageHelpButton />
          <Button variant="ghost" size="sm" asChild>
            <NavLink
              to="/einstellungen"
              aria-label={settingsLabel(warnings.length, hasUpdate)}
              className="relative aria-[current=page]:bg-secondary"
            >
              <SettingsIcon aria-hidden="true" />
              <span className="hidden md:inline">
                {t('navigation.settings')}
              </span>
              {(warnings.length > 0 || hasUpdate) && (
                <span
                  aria-hidden="true"
                  data-testid="settings-warning-dot"
                  className="absolute top-1 left-5 size-2 rounded-full bg-amber-500 ring-2 ring-card"
                />
              )}
            </NavLink>
          </Button>
          {account && (
            <span className="hidden max-w-40 items-center gap-1.5 truncate text-sm text-muted-foreground sm:inline-flex">
              <UserIcon aria-hidden="true" className="size-4 shrink-0" />
              <span className="truncate">
                {account.displayName || account.username}
              </span>
            </span>
          )}
          <Button
            variant="outline"
            size="sm"
            busy={logout.isPending}
            busyLabel={t('header.signingOut')}
            onClick={() => logout.mutate()}
          >
            {t('header.signOut')}
          </Button>
        </div>
        {logout.isError && (
          <div className="mx-auto max-w-page px-4 pb-2">
            <FormError message={errorMessage(logout.error)} />
          </div>
        )}
      </header>
      <UnencryptedConnectionNotice />
      <StatusBanners />
      <SettingsWarningsContext value={warnings}>
        <Outlet context={accountLanguage} />
      </SettingsWarningsContext>
    </>
  )
}
