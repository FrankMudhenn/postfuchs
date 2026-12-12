import { Loader2Icon } from 'lucide-react'
import type { ReactNode, Ref } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

export function SettingsPart({
  title,
  dirty,
  children,
}: {
  title: string
  saveMode: 'instant' | 'button'
  dirty?: boolean
  children: ReactNode
}) {
  const { t } = useTranslation('settings')
  return (
    <div
      className={cn(
        'border-t border-frame px-5 first:border-t-0 [[data-slot=card-header]+&]:border-t-0',
        dirty && 'shadow-[inset_5px_0_0_var(--color-unsaved)]',
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 py-3">
        <h3 className="font-bold">{title}</h3>
        {/* Always present, so screen readers announce the tag when it appears.
            Without it nothing tells them that this group needs its button. */}
        <div role="status">
          {dirty && (
            <Trans
              t={t}
              i18nKey="layout.unsavedPart"
              components={{
                partTitle: <span className="sr-only" />,
                title: <>{title}</>,
                badge: (
                  <span className="rounded-md border border-yellow-800 bg-card px-2 py-1 text-sm text-yellow-900" />
                ),
                mark: <span aria-hidden="true" />,
                hint: <span className="sr-only" />,
              }}
            />
          )}
        </div>
      </div>
      {children}
    </div>
  )
}

export function SettingRow({
  label,
  htmlFor,
  labelId,
  hint,
  changed,
  children,
}: {
  label: ReactNode
  htmlFor?: string
  labelId?: string
  hint?: ReactNode
  changed?: boolean
  children: ReactNode
}) {
  const { t } = useTranslation('settings')
  // eslint-disable-next-line postfuchs/no-literal-text -- These are HTML tag names.
  const Label = htmlFor ? 'label' : 'span'
  return (
    <div
      data-slot="setting-row"
      data-changed={changed}
      className="grid min-w-0 items-start gap-x-6 gap-y-2 border-border py-3 @2xl:grid-cols-[17rem_minmax(0,1fr)] [[data-slot=setting-row]+&]:border-t data-[changed=true]:[&_:is(input,select,textarea)]:border-2 data-[changed=true]:[&_:is(input,select,textarea)]:border-unsaved"
    >
      <div>
        <Label id={labelId} htmlFor={htmlFor} className="font-bold">
          {label}
          {changed && (
            <>
              <span aria-hidden="true" className="ml-1 text-yellow-900">
                ✎
              </span>
              <span className="sr-only">{t('layout.changedSuffix')}</span>
            </>
          )}
        </Label>
        {hint && (
          <div className="max-w-[44ch] text-sm text-muted-foreground">
            {hint}
          </div>
        )}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  )
}

export function PartFooter({ children }: { children: ReactNode }) {
  return <div className="grid gap-3 py-3 @2xl:pl-[18.5rem]">{children}</div>
}

export function DraftActions({
  dirty,
  busy,
  discard,
  saveLabel,
  busyLabel,
  disabled = !dirty,
}: {
  dirty: boolean
  busy: boolean
  discard: () => void
  saveLabel?: string
  busyLabel?: string
  disabled?: boolean
}) {
  const { t } = useTranslation(['settings', 'common'])
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        type="submit"
        disabled={disabled}
        busy={busy}
        busyLabel={
          busyLabel === undefined ? t('common:saveNotice.saving') : busyLabel
        }
      >
        {saveLabel === undefined ? t('layout.save') : saveLabel}
      </Button>
      <Button
        type="button"
        variant="outline"
        disabled={!dirty || busy}
        onClick={discard}
      >
        {t('layout.discardChanges')}
      </Button>
    </div>
  )
}

export function SettingsPageFrame({
  title,
  headingRef,
  top,
  aside,
  children,
}: {
  title: string
  headingRef?: Ref<HTMLHeadingElement>
  top?: ReactNode
  aside?: ReactNode
  children: ReactNode
}) {
  return (
    <main className="mx-auto grid w-full max-w-page gap-5 px-4 py-6">
      <h1
        ref={headingRef}
        tabIndex={headingRef ? -1 : undefined}
        className="text-2xl font-semibold"
      >
        {title}
      </h1>
      {top}
      <div
        className={cn(
          'grid items-start gap-5',
          aside && 'lg:grid-cols-[minmax(0,2fr)_minmax(18rem,1fr)]',
        )}
      >
        <div className="grid min-w-0 gap-5">{children}</div>
        {aside && <aside className="grid min-w-0 gap-5">{aside}</aside>}
      </div>
    </main>
  )
}

export function InstantSaveNote({
  pending,
  failed,
  checking,
  unknown,
}: {
  pending: boolean
  failed: boolean
  checking: boolean
  unknown: boolean
}) {
  const { t } = useTranslation()
  if (pending) {
    return (
      <span
        role="status"
        className="inline-flex items-center gap-2 text-sm text-muted-foreground"
      >
        <Loader2Icon aria-hidden="true" className="size-4 animate-spin" />
        {t(checking ? 'saveNotice.checking' : 'saveNotice.saving')}
      </span>
    )
  }
  if (unknown)
    return (
      <span role="alert" className="text-sm text-destructive">
        {t('saveNotice.unknown')}
      </span>
    )
  if (failed)
    return (
      <span className="text-sm text-destructive">
        ✕ {t('saveNotice.failed')}
      </span>
    )
  return null
}
