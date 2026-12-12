import { senderKindSchema, senderKinds } from '@postfuchs/shared'
import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useSearchParams } from 'react-router'
import noResults from '@/assets/no-results.webp'
import { FormError } from '@/components/auth-form'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { errorMessage } from '@/lib/api'
import { formatDate } from '@/lib/documents'
import { formatLocale } from '@/lib/i18n'
import { senderKindKeys, useSenderList } from '@/lib/senders'

export function SendersPage() {
  const { t } = useTranslation(['senders', 'common'])
  const id = useId()
  const [search, setSearch] = useSearchParams()
  const q = (search.get('q') ?? '').slice(0, 200)
  const art = senderKindSchema.safeParse(search.get('art')).data
  const list = useSenderList({ q, art })
  const locale = formatLocale()

  function setFilter(key: 'q' | 'art', value: string) {
    const next = new URLSearchParams(search)
    if (value) next.set(key, value)
    else next.delete(key)
    setSearch(next, { replace: key === 'q' })
  }

  return (
    <main className="mx-auto grid w-full max-w-page min-w-0 gap-5 px-4 py-6">
      <h1 className="text-2xl font-bold">{t('common:navigation.senders')}</h1>
      <Card>
        <CardContent
          role="search"
          className="grid min-w-0 gap-3 sm:grid-cols-2"
        >
          <div className="grid min-w-0 gap-1">
            <Label htmlFor={`${id}-search`}>{t('filters.search')}</Label>
            <Input
              id={`${id}-search`}
              type="search"
              value={q}
              maxLength={200}
              onChange={(event) => setFilter('q', event.target.value)}
            />
          </div>
          <div className="grid min-w-0 gap-1">
            <Label htmlFor={`${id}-kind`}>{t('filters.kind')}</Label>
            <NativeSelect
              id={`${id}-kind`}
              value={art ?? ''}
              onChange={(event) => setFilter('art', event.target.value)}
            >
              <option value="">{t('filters.allKinds')}</option>
              {senderKinds.map((kind) => (
                <option key={kind} value={kind}>
                  {t(`kinds.${senderKindKeys[kind]}`)}
                </option>
              ))}
            </NativeSelect>
          </div>
        </CardContent>
      </Card>
      {list.isPending && <p role="status">{t('list.loading')}</p>}
      <FormError message={list.isError ? errorMessage(list.error) : null} />
      {list.data && (
        <>
          {list.data.suggestionCount > 0 && (
            <Card>
              <CardContent className="text-sm">
                <p>
                  {t('list.suggestions', {
                    count: list.data.suggestionCount,
                    locale,
                    useGrouping: false,
                  })}
                </p>
                <p>{t('list.reviewSuggestions')}</p>
              </CardContent>
            </Card>
          )}
          {list.data.items.length === 0 ? (
            q.trim() || art ? (
              <div className="grid justify-items-center gap-2 text-center text-muted-foreground">
                <img
                  src={noResults}
                  width="480"
                  height="320"
                  alt=""
                  className="h-auto w-60"
                />
                <p>{t('list.noMatches')}</p>
              </div>
            ) : (
              <p className="text-muted-foreground">{t('list.empty')}</p>
            )
          ) : (
            <Card aria-label={t('list.label')}>
              <CardHeader>
                <CardTitle>{t('list.heading')}</CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="grid min-w-0 gap-3 @2xl:grid-cols-2 @5xl:grid-cols-3">
                  {list.data.items.map((sender) => (
                    <li key={sender.id} className="min-w-0">
                      <Link
                        to={`/absender/${sender.id}`}
                        className="grid h-full min-w-0 content-start gap-1 rounded-lg border border-frame p-3 wrap-anywhere hover:border-primary focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="min-w-0 font-semibold">
                            {sender.name}
                          </span>
                          <Badge variant="secondary">
                            {sender.kind
                              ? t(`kinds.${senderKindKeys[sender.kind]}`)
                              : t('list.unknownKind')}
                          </Badge>
                          {sender.suggestionCount > 0 && (
                            <Badge>{t('list.possibleDuplicate')}</Badge>
                          )}
                        </div>
                        {sender.aliases.length > 0 && (
                          <p className="text-sm text-muted-foreground">
                            {t('list.aliases', {
                              names: sender.aliases.join(', '),
                            })}
                          </p>
                        )}
                        <p className="flex flex-wrap gap-x-3 text-sm text-muted-foreground">
                          <span>
                            {t('list.letters', {
                              count: sender.documentCount,
                              locale,
                              useGrouping: false,
                            })}
                          </span>
                          <span>
                            {t('list.openPayments', {
                              count: sender.openPaymentCount,
                              locale,
                              useGrouping: false,
                            })}
                          </span>
                          <span>
                            {t('list.latestLetter', {
                              date:
                                formatDate(sender.lastLetterDate) ??
                                t('list.noDate'),
                            })}
                          </span>
                        </p>
                      </Link>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}
        </>
      )}
    </main>
  )
}
