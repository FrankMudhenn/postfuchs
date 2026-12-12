import {
  accountCreateSchema,
  accountSetupSchema,
  credentialsSchema,
  displayNameMaxLength,
} from '@postfuchs/shared'
import i18n from 'i18next'
import { useId, useState, type ComponentProps, type SubmitEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { z } from 'zod'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { errorMessage } from '@/lib/api'
import { inputIssueText } from '@/lib/input-issues'

export function FormField({
  label,
  ...input
}: ComponentProps<typeof Input> & { label: string }) {
  const id = useId()
  return (
    <div className="grid min-w-0 gap-2">
      <Label htmlFor={id}>{label}</Label>
      <Input required {...input} id={id} />
    </div>
  )
}

export function FormError({ message }: { message: string | null }) {
  return message ? (
    <Alert variant="destructive">
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  ) : null
}

export function passwordMismatch() {
  return i18n.t('auth:credentials.passwordMismatch')
}

function validationMessage(issue: z.core.$ZodIssue | undefined): string {
  if (issue?.path[0] === 'setupCode' && issue.code !== 'invalid_type')
    return i18n.t('auth:credentials.invalidSetupCode')
  return inputIssueText(issue, i18n.t('auth:credentials.invalidInput'))
}

export function hasFormInput(form: HTMLFormElement) {
  for (const value of new FormData(form).values()) {
    if (value !== '') return true
  }
  return false
}

export function CredentialsForm({
  submitLabel,
  mode = 'login',
  pending,
  busyLabel,
  submit,
  onDirtyChange,
}: {
  submitLabel: string
  mode?: 'login' | 'setup' | 'add'
  pending: boolean
  busyLabel?: string
  onDirtyChange?: (dirty: boolean) => void
  submit: (credentials: {
    username: string
    password: string
    displayName?: string
    setupCode?: string
    currentPassword?: string
  }) => Promise<unknown>
}) {
  const { t } = useTranslation('auth')
  const [error, setError] = useState<string | null>(null)

  async function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    setError(null)
    const form = event.currentTarget
    const fields = new FormData(form)
    const credentials = {
      username: fields.get('username'),
      password: fields.get('password'),
    }
    const displayName = String(fields.get('displayName') ?? '').trim()
    const newAccount = {
      ...credentials,
      // Left empty, the account shows its username.
      displayName: displayName === '' ? undefined : displayName,
    }
    const parsed =
      mode === 'setup'
        ? accountSetupSchema.safeParse({
            ...newAccount,
            setupCode: fields.get('setupCode'),
          })
        : mode === 'add'
          ? accountCreateSchema.safeParse({
              ...newAccount,
              currentPassword: fields.get('currentPassword'),
            })
          : credentialsSchema.safeParse(credentials)
    if (!parsed.success) {
      setError(validationMessage(parsed.error.issues[0]))
      return
    }
    if (
      mode !== 'login' &&
      parsed.data.password !== fields.get('repeatPassword')
    ) {
      setError(passwordMismatch())
      return
    }
    try {
      await submit(parsed.data)
      form.reset()
      onDirtyChange?.(false)
    } catch (error) {
      setError(errorMessage(error))
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      onChange={(event) => onDirtyChange?.(hasFormInput(event.currentTarget))}
      noValidate
    >
      <fieldset disabled={pending} className="grid min-w-0 gap-4">
        <FormField
          label={t('credentials.username')}
          name="username"
          autoComplete="username"
          autoCapitalize="none"
        />
        <FormField
          label={t('credentials.password')}
          name="password"
          type="password"
          autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
        />
        {mode !== 'login' && (
          <FormField
            label={t('credentials.repeatPassword')}
            name="repeatPassword"
            type="password"
            autoComplete="new-password"
          />
        )}
        {/* After the password fields, so password managers never take it
            for the username. */}
        {mode !== 'login' && (
          <FormField
            label={t('credentials.displayName')}
            name="displayName"
            autoComplete="off"
            required={false}
            maxLength={displayNameMaxLength}
          />
        )}
        {mode === 'setup' && (
          <div className="grid gap-2">
            <FormField
              label={t('credentials.setupCode')}
              name="setupCode"
              type="password"
              autoComplete="off"
            />
            <p className="text-sm text-muted-foreground">
              {t('credentials.setupCodeHint')}
            </p>
          </div>
        )}
        {mode === 'add' && (
          <FormField
            label={t('credentials.currentPassword')}
            name="currentPassword"
            type="password"
            autoComplete="current-password"
          />
        )}
        <FormError message={error} />
        <Button type="submit" busy={pending} busyLabel={busyLabel}>
          {submitLabel}
        </Button>
      </fieldset>
    </form>
  )
}
