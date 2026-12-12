import type { FilingRule } from '@postfuchs/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import i18n from 'i18next'
import { useEffect, useId, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { FormError } from '@/components/auth-form'
import {
  FilingRuleDialog,
  type RuleAction,
} from '@/components/filing-rule-dialog'
import { useSaveNotice } from '@/components/save-notice'
import { SettingsPageFrame } from '@/components/settings-layout'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { errorMessage } from '@/lib/api'
import { dayOf } from '@/lib/calendar'
import {
  filingRulesQuery,
  saveRuleChange,
  type RuleChange,
} from '@/lib/filing-rules'
import { filingRuleLabel, shelfQuery } from '@/lib/folders'
import { formatLocale } from '@/lib/i18n'
import { sendWhenOnline } from '@/lib/offline-write'

const dateFormats = new Map<string, Intl.DateTimeFormat>()

function filingHistory({ letterCount: count, lastFiledAt }: FilingRule) {
  const locale = formatLocale()
  if (!lastFiledAt)
    return count === 0
      ? i18n.t('filing:rules.neverFiled')
      : i18n.t('filing:rules.filed', { count, locale })

  let formatter = dateFormats.get(locale)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, {
      dateStyle: 'long',
      timeZone: 'UTC',
    })
    dateFormats.set(locale, formatter)
  }
  const date = formatter.format(new Date(dayOf(new Date(lastFiledAt))))
  return count === 0
    ? i18n.t('filing:rules.lastFiledNoneRemain', { date })
    : i18n.t('filing:rules.lastFiled', { count, date, locale })
}

export function FilingRulesPage() {
  const { t } = useTranslation(['filing', 'common'])
  const client = useQueryClient()
  const { notify } = useSaveNotice()
  const rules = useQuery(filingRulesQuery(client))
  const shelf = useQuery(shelfQuery(client))
  const [action, setAction] = useState<RuleAction | null>(null)
  const [notice, setNotice] = useState<{
    message: string
    undo: RuleChange
  } | null>(null)
  const [restored, setRestored] = useState(false)
  const opener = useRef<HTMLElement>(null)
  const saved = useRef(false)
  const noticeId = useId()
  const undoButton = useRef<HTMLButtonElement>(null)
  const restoredStatus = useRef<HTMLParagraphElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const undoing = useRef(false)
  useEffect(() => {
    if (restored) restoredStatus.current?.focus()
  }, [restored])

  const undo = useMutation({
    networkMode: 'always',
    mutationFn: (change: RuleChange) =>
      sendWhenOnline(() => saveRuleChange(client, change)),
    onSuccess: () => {
      setNotice(null)
      setRestored(true)
    },
    onError: (error) => notify('error', errorMessage(error)),
    onSettled: () => {
      undoing.current = false
    },
  })

  function open(next: RuleAction, trigger: HTMLElement) {
    if (action || undoing.current) return
    opener.current = trigger
    saved.current = false
    setAction(next)
  }

  const groups = new Map<number, FilingRule[]>()
  for (const rule of rules.data ?? []) {
    const group = groups.get(rule.folder.id) ?? []
    group.push(rule)
    groups.set(rule.folder.id, group)
  }

  const blocked = undo.isPending || action !== null
  return (
    <SettingsPageFrame
      title={t('rules.title')}
      headingRef={heading}
      top={
        <div>
          {!!shelf.data?.folders.length && (
            <Button
              disabled={blocked}
              onClick={(event) => open({ kind: 'create' }, event.currentTarget)}
            >
              {t('rules.new')}
            </Button>
          )}
        </div>
      }
    >
      {notice && (
        <Card>
          <CardContent className="flex flex-wrap items-center gap-3">
            <p id={noticeId} role="status">
              {notice.message}
            </p>
            <Button
              ref={undoButton}
              aria-describedby={noticeId}
              variant="outline"
              disabled={action !== null}
              busy={undo.isPending}
              busyLabel={t('common:actions.undoing')}
              onClick={() => {
                if (action || undoing.current) return
                undoing.current = true
                undo.mutate(notice.undo)
              }}
            >
              {t('common:actions.undo')}
            </Button>
          </CardContent>
        </Card>
      )}
      {restored && (
        <p ref={restoredStatus} role="status" tabIndex={-1}>
          {t('undoComplete')}
        </p>
      )}
      {rules.isPending && <p role="status">{t('rules.loading')}</p>}
      {shelf.isPending && <p role="status">{t('shelf.loading')}</p>}
      <FormError message={rules.isError ? errorMessage(rules.error) : null} />
      <FormError message={shelf.isError ? errorMessage(shelf.error) : null} />
      {shelf.data?.folders.length === 0 && (
        <p>
          <Trans
            t={t}
            i18nKey="rules.needsFolder"
            components={{
              shelfLink: (
                <Link className="underline underline-offset-2" to="/ablage" />
              ),
            }}
          />
        </p>
      )}
      {rules.data?.length === 0 && !!shelf.data?.folders.length && (
        <p className="text-sm text-muted-foreground">{t('rules.empty')}</p>
      )}
      {[...groups.values()].map((group) => {
        const { folder } = group[0]!
        return (
          <Card key={folder.id} aria-labelledby={`rule-folder-${folder.id}`}>
            <CardHeader>
              <CardTitle
                id={`rule-folder-${folder.id}`}
                className="flex min-w-0 items-center gap-2 wrap-anywhere"
              >
                <span
                  className="folder-color size-3 shrink-0 rounded-sm border border-current"
                  data-color={folder.color}
                  aria-hidden="true"
                />
                {folder.name}
              </CardTitle>
            </CardHeader>
            <ul className="divide-y divide-border">
              {group.map((rule) => {
                const title = `${filingRuleLabel(rule)} → ${rule.folder.name}`
                return (
                  <li
                    key={rule.id}
                    className="flex min-w-0 flex-wrap items-center justify-between gap-3 px-5 py-4"
                  >
                    <div className="min-w-0 wrap-anywhere">
                      <p className="font-medium">{title}</p>
                      <p className="text-sm text-muted-foreground">
                        {filingHistory(rule)}
                      </p>
                      {!rule.enabled && (
                        <p className="text-sm text-muted-foreground">
                          {t('rules.disabled')}
                        </p>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="flex min-h-9 cursor-pointer items-center gap-2 px-1 text-sm">
                        <input
                          type="checkbox"
                          role="switch"
                          aria-label={t('rules.toggleNamed', { title })}
                          checked={rule.enabled}
                          disabled={blocked}
                          onChange={(event) => {
                            // Not saved at once: a preview first shows which letters would move.
                            open({ kind: 'toggle', rule }, event.currentTarget)
                          }}
                        />
                        {t('rules.enabled')}
                      </label>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={blocked}
                        aria-label={t('rules.editNamed', { title })}
                        onClick={(event) =>
                          open({ kind: 'edit', rule }, event.currentTarget)
                        }
                      >
                        {t('rules.edit')}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={blocked}
                        aria-label={t('rules.deleteNamed', { title })}
                        onClick={(event) =>
                          open({ kind: 'delete', rule }, event.currentTarget)
                        }
                      >
                        {t('common:actions.delete')}
                      </Button>
                    </div>
                  </li>
                )
              })}
            </ul>
          </Card>
        )
      })}
      {action && (
        <FilingRuleDialog
          action={action}
          folders={shelf.data?.folders ?? []}
          onClose={() => setAction(null)}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            if (saved.current) undoButton.current?.focus()
            else if (opener.current?.isConnected) opener.current.focus()
            else heading.current?.focus()
          }}
          onSaved={(message, change) => {
            saved.current = true
            undo.reset()
            setRestored(false)
            setNotice({ message, undo: change })
            setAction(null)
          }}
        />
      )}
    </SettingsPageFrame>
  )
}
