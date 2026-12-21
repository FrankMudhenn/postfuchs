import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, Navigate, Route, Routes, useLocation } from 'react-router'
import noResults from '@/assets/no-results.webp'
import pageNotFound from '@/assets/page-not-found.webp'
import { FormError } from '@/components/auth-form'
import { ProtectedLayout, RequireAuth } from '@/components/protected-layout'
import { SaveNoticeProvider } from '@/components/save-notice'
import { SettingsPageFrame } from '@/components/settings-layout'
import { SettingsSectionLayout } from '@/components/settings-section-layout'
import { StatusCard } from '@/components/status-card'
import { Button } from '@/components/ui/button'
import { UpdateNotice } from '@/components/update-notice'
import { sessionOptions, watchAccountChanges } from '@/lib/api'
import { filingRulesPath } from '@/lib/filing-rules'
import { AboutPage } from '@/pages/about'
import { AccountsPage } from '@/pages/accounts'
import { CalendarPage } from '@/pages/calendar'
import { ContractPage } from '@/pages/contract'
import { ContractsPage } from '@/pages/contracts'
import { FilingPage } from '@/pages/filing'
import { FilingRulesPage } from '@/pages/filing-rules'
import { LetterPage } from '@/pages/letter'
import { PaymentPage } from '@/pages/payment'
import { PaymentsPage } from '@/pages/payments'
import { QuestionsPage } from '@/pages/questions'
import { ScannerPage } from '@/pages/scanner'
import { SenderPage } from '@/pages/sender'
import { SendersPage } from '@/pages/senders'
import { SettingsPage } from '@/pages/settings'
import { SettingsOverviewPage } from '@/pages/settings-overview'
import { LoginPage, SetupPage } from '@/pages/sign-in'
import { StoragePage } from '@/pages/storage'
import { TransferPage } from '@/pages/transfer'
import { TrashPage } from '@/pages/trash'
import { SharePage } from '@/pages/share'

function StatusPage() {
  const { t } = useTranslation('settings')
  return (
    <SettingsPageFrame title={t('overview.sections.status.title')}>
      <StatusCard />
    </SettingsPageFrame>
  )
}

function NotFoundPage() {
  const { t } = useTranslation()
  return (
    <main className="grid justify-items-center gap-4 p-6 text-center">
      <img
        src={pageNotFound}
        width="480"
        height="320"
        alt=""
        className="h-auto w-60"
      />
      <h1 className="text-2xl font-bold">{t('app.notFound')}</h1>
      <Button variant="link" asChild>
        <Link to="/zu-erledigen">{t('app.backToToDo')}</Link>
      </Button>
    </main>
  )
}

function LegacySettingsRedirect({ pathname }: { pathname: string }) {
  const { search, hash } = useLocation()
  return <Navigate to={{ pathname, search, hash }} replace />
}

function LegacyShelfRedirect() {
  const { search, hash, state } = useLocation()
  return (
    <Navigate
      to={{ pathname: '/ablage', search, hash }}
      replace
      state={state}
    />
  )
}

export function App() {
  return (
    <SaveNoticeProvider>
      <UpdateNotice />
      <AppRoutes />
    </SaveNoticeProvider>
  )
}

function AppRoutes() {
  const { t } = useTranslation()
  const client = useQueryClient()
  const session = useQuery(sessionOptions(client))
  // Reloads the page when its account ends or changes (#209), also when the
  // session ends on the server (reset, removal) or in another tab.
  useEffect(() => watchAccountChanges(client), [client])
  const accountId = session.data?.account?.id ?? null
  if (session.isPending)
    return (
      <main className="p-6" role="status">
        {t('app.loadingSession')}
      </main>
    )
  // A failed background refetch keeps the last known session on screen.
  if (session.isError && !session.data) {
    return (
      <main className="mx-auto grid w-full max-w-sm gap-4 p-6">
        <img
          src={noResults}
          width="480"
          height="320"
          alt=""
          className="h-auto w-60 justify-self-center"
        />
        <FormError message={t('app.sessionFailed')} />
        <Button
          disabled={session.isFetching}
          onClick={() => void session.refetch()}
        >
          {t('actions.retry')}
        </Button>
      </main>
    )
  }

  return (
    <Routes>
      <Route path="/anmelden" element={<LoginPage session={session.data} />} />
      <Route
        path="/einrichten"
        element={<SetupPage session={session.data} />}
      />
      <Route element={<RequireAuth session={session.data} />}>
        <Route
          path="/status"
          element={<LegacySettingsRedirect pathname="/einstellungen/status" />}
        />
        <Route
          path="/scanner"
          element={<LegacySettingsRedirect pathname="/einstellungen/scanner" />}
        />
        <Route
          path="/speicher"
          element={
            <LegacySettingsRedirect pathname="/einstellungen/speicher" />
          }
        />
        <Route
          path="/konten"
          element={<LegacySettingsRedirect pathname="/einstellungen/konten" />}
        />
        {/* A different account gets fresh pages, without the previous form state. */}
        <Route
          element={
            <ProtectedLayout
              key={accountId ?? 'none'}
              account={session.data.account}
            />
          }
        >
          {/* The to-do list is the start page; the system status has its own. */}
          <Route path="/" element={<Navigate to="/zu-erledigen" replace />} />
          <Route path="/ablage" element={<FilingPage />} />
          <Route path="/ablage/regal" element={<LegacyShelfRedirect />} />
          <Route path="/ablage/:id" element={<LetterPage />} />
          <Route path="/papierkorb" element={<TrashPage />} />
          <Route path="/teilen" element={<SharePage />} />
          <Route path="/zu-erledigen" element={<PaymentsPage />} />
          <Route path="/zu-erledigen/:id" element={<PaymentPage />} />
          <Route path="/ueberweisungen/:id" element={<TransferPage />} />
          <Route path="/vertraege" element={<ContractsPage />} />
          <Route path="/vertraege/:id" element={<ContractPage />} />
          <Route path="/absender" element={<SendersPage />} />
          <Route path="/absender/:id" element={<SenderPage />} />
          <Route path="/fragen" element={<QuestionsPage />} />
          <Route path="/einstellungen">
            <Route index element={<SettingsOverviewPage />} />
            <Route element={<SettingsSectionLayout />}>
              <Route path="ki" element={<SettingsPage />} />
              <Route path="scanner" element={<ScannerPage />} />
              <Route path="speicher" element={<StoragePage />} />
              <Route path={filingRulesPath} element={<FilingRulesPage />} />
              <Route path="kalender" element={<CalendarPage />} />
              <Route
                path="konten"
                element={
                  session.data.account && (
                    <AccountsPage account={session.data.account} />
                  )
                }
              />
              <Route path="status" element={<StatusPage />} />
              <Route path="ueber" element={<AboutPage />} />
            </Route>
          </Route>
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Route>
    </Routes>
  )
}
