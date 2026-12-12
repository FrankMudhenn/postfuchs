import { accountSchema, type SessionResponse } from '@postfuchs/shared'
import { useQueryClient } from '@tanstack/react-query'
import { useId, useState, type ReactNode } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { Navigate, useLocation, type Path } from 'react-router'
import mascot from '@/assets/mascot.webp'
import { CredentialsForm, FormError } from '@/components/auth-form'
import { ExternalLink } from '@/components/external-link'
import { PageHelpButton } from '@/components/page-help'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import {
  ApiError,
  apiFetch,
  sessionKey,
  sessionGenerationOf,
  setSessionAccount,
  useCredentialMutation,
  parseResponse,
} from '@/lib/api'
import {
  availableLanguages,
  readAccountLanguageMirror,
  readDeviceLanguage,
  saveAccountLanguageMirror,
  saveDeviceLanguage,
  setLanguage,
} from '@/lib/i18n'

function DeviceLanguageSelect() {
  const { t, i18n } = useTranslation()
  const id = useId()
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)

  async function changeLanguage(code: string) {
    if (pending) return
    const previous = readDeviceLanguage()
    const previousAccount = readAccountLanguageMirror()
    setPending(true)
    setFailed(false)
    saveDeviceLanguage(code)
    saveAccountLanguageMirror(null)
    try {
      await setLanguage(code)
    } catch {
      saveDeviceLanguage(previous)
      saveAccountLanguageMirror(previousAccount)
      setFailed(true)
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>{t('language.label')}</Label>
      <NativeSelect
        id={id}
        value={i18n.language}
        className="aria-disabled:cursor-wait aria-disabled:opacity-70"
        aria-disabled={pending || undefined}
        aria-busy={pending || undefined}
        onChange={(event) => void changeLanguage(event.currentTarget.value)}
      >
        {availableLanguages().map(({ code, name }) => (
          <option key={code} value={code} lang={code}>
            {name}
          </option>
        ))}
      </NativeSelect>
      {failed && <FormError message={t('api.requestFailed')} />}
    </div>
  )
}

function SignInCard({
  title,
  sourceUrl,
  children,
}: {
  title: string
  sourceUrl: string
  children: ReactNode
}) {
  const { t } = useTranslation('auth')
  return (
    <main className="mx-auto grid min-h-svh w-full max-w-sm content-center gap-4 px-4 py-8">
      <img
        src={mascot}
        width="400"
        height="438"
        alt=""
        className="h-auto w-28 justify-self-center sm:w-40"
      />
      <Card>
        <CardHeader className="flex-nowrap">
          <h1 className="text-xl font-semibold">{title}</h1>
          <PageHelpButton />
        </CardHeader>
        <CardContent>{children}</CardContent>
      </Card>
      <DeviceLanguageSelect />
      {/* The public session supplies this instance's source URL before sign-in
          (AGPL section 13). */}
      <p className="text-center text-sm text-muted-foreground">
        <Trans
          t={t}
          i18nKey="card.licence"
          components={{
            licenceLink: (
              <ExternalLink
                href="https://www.gnu.org/licenses/agpl-3.0.html"
                className="underline underline-offset-2"
              />
            ),
            sourceLink: (
              <ExternalLink
                href={sourceUrl}
                className="underline underline-offset-2"
              />
            ),
          }}
        />
      </p>
    </main>
  )
}

function useSignIn(path: '/api/auth/login' | '/api/auth/setup') {
  const client = useQueryClient()
  return useCredentialMutation(
    async (body: {
      username: string
      password: string
      displayName?: string
      setupCode?: string
    }) => {
      const answer = await apiFetch(client, path, { method: 'POST', body })
      return {
        account: parseResponse(accountSchema, answer),
        generation: sessionGenerationOf(answer),
      }
    },
    {
      onSuccess: ({ account, generation }) =>
        setSessionAccount(client, account, generation),
      // 409: someone else finished the setup, or the session expired meanwhile.
      onError: (error) => {
        if (error instanceof ApiError && error.status === 409)
          void client.invalidateQueries({ queryKey: sessionKey, exact: true })
      },
    },
  )
}

export function LoginPage({ session }: { session: SessionResponse }) {
  const { t } = useTranslation('auth')
  const location = useLocation()
  const login = useSignIn('/api/auth/login')
  const returnTo = (location.state as { returnTo?: Path } | null)?.returnTo
  if (session.setupRequired) return <Navigate to="/einrichten" replace />
  if (session.account) {
    const target = login.isPending || login.isSuccess ? (returnTo ?? '/') : '/'
    return <Navigate to={target} replace />
  }

  return (
    <SignInCard title={t('signIn.title')} sourceUrl={session.sourceUrl}>
      <CredentialsForm
        submitLabel={t('signIn.submit')}
        busyLabel={t('signIn.busy')}
        pending={login.isPending}
        submit={login.submit}
      />
    </SignInCard>
  )
}

export function SetupPage({ session }: { session: SessionResponse }) {
  const { t } = useTranslation('auth')
  const setup = useSignIn('/api/auth/setup')
  if (!session.setupRequired) return <Navigate to="/anmelden" replace />

  return (
    <SignInCard title={t('setup.title')} sourceUrl={session.sourceUrl}>
      <CredentialsForm
        submitLabel={t('setup.submit')}
        mode="setup"
        busyLabel={t('setup.busy')}
        pending={setup.isPending}
        submit={setup.submit}
      />
    </SignInCard>
  )
}
