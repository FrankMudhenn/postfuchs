import type {
  QuestionLetter,
  QuestionSearch,
  QuestionSumPayment,
} from '@postfuchs/shared'
import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import { ExternalLink } from '@/components/external-link'
import { providerNames } from '@/lib/ai-settings'
import { formatMicroUsd } from '@/lib/analysis-cost'
import { formatDate } from '@/lib/documents'
import { formatAmount } from '@/lib/payments'
import {
  unclearText,
  periodText,
  type AnsweredQuestion,
  type QuestionOutcome,
} from '@/lib/questions'

type Sum = Extract<QuestionOutcome, { result: 'sum' }>

/**
 * The body of a card for a finished question, the same for an answer just
 * given and one from the history. Everything from the provider, the
 * letters and the payments is shown as plain text.
 */
export function AnsweredBody({ data }: { data: AnsweredQuestion }) {
  const { t } = useTranslation('questions')
  const { outcome } = data
  const period =
    outcome.result === 'sum' ? null : periodText(data.search?.period ?? null)
  return (
    <>
      {outcome.result === 'answer' && (
        <AnswerOutcome
          outcome={outcome}
          provider={data.provider}
          model={data.model}
        />
      )}
      {outcome.result === 'no-matches' && (
        <>
          <p>
            {outcome.excludedMatches > 0
              ? t('entry.noAllowedMatches')
              : t('entry.noMatches')}
          </p>
          {outcome.excludedMatches > 0 && (
            <p className="text-sm text-muted-foreground">
              {t('entry.excludedOnly', { count: outcome.excludedMatches })}
            </p>
          )}
        </>
      )}
      {outcome.result === 'sum' && <SumOutcome sum={outcome} />}
      {/* A period the AI suggested hides letters outside it: always said. */}
      {period !== null && (
        <p className="text-sm font-medium">
          {t('entry.periodUsed', { period })}
        </p>
      )}
      {data.privateMatches !== null && data.privateMatches.length > 0 && (
        <PrivateMatches letters={data.privateMatches} />
      )}
      {data.privateLettersExist === true && (
        <p className="text-sm text-muted-foreground">
          {outcome.result === 'sum'
            ? t('entry.privateNotIncludedSum')
            : t('entry.privateNotIncluded')}
        </p>
      )}
      {data.privateMatches === null && data.privateMatchCount > 0 && (
        <p className="text-sm text-muted-foreground">
          {t('entry.privateMatchCount', { count: data.privateMatchCount })}
        </p>
      )}
      {data.hiddenLetters > 0 && (
        <p className="text-sm text-muted-foreground">
          {/* A sum keeps its totals; only the list of payments shrinks. */}
          {outcome.result === 'sum'
            ? t('history.hiddenLettersSum', { count: data.hiddenLetters })
            : t('history.hiddenLetters', { count: data.hiddenLetters })}
        </p>
      )}
      {/* A sum does not use the search; its card says what counted. */}
      {data.search !== null && outcome.result !== 'sum' && (
        <SearchDetails search={data.search} />
      )}
      <div className="grid gap-1 text-sm text-muted-foreground">
        <p>
          {data.cost.microUsd === null
            ? t('entry.costUnknown')
            : t('entry.cost', { amount: formatMicroUsd(data.cost.microUsd) })}
        </p>
        {outcome.result !== 'answer' && (
          <p>
            {t('entry.provider', {
              provider: providerNames[data.provider],
              model: data.model,
            })}
          </p>
        )}
      </div>
      {!data.saved && (
        <p className="text-sm font-medium">{t('history.notSaved')}</p>
      )}
    </>
  )
}

function AnswerOutcome({
  outcome,
  provider,
  model,
}: {
  outcome: Extract<QuestionOutcome, { result: 'answer' }>
  provider: AnsweredQuestion['provider']
  model: string
}) {
  const { t } = useTranslation('questions')
  return (
    <>
      {/* Plain text from the provider: never read as markup. */}
      <p className="whitespace-pre-wrap break-words">{outcome.answer}</p>
      {outcome.sources.length > 0 ? (
        <section className="grid gap-2">
          <h4 className="text-sm font-semibold">{t('entry.sources')}</h4>
          <LetterList letters={outcome.sources} />
        </section>
      ) : (
        <p className="text-sm text-muted-foreground">{t('entry.noSources')}</p>
      )}
      {outcome.excludedMatches > 0 && (
        <p className="text-sm text-muted-foreground">
          {t('entry.excluded', { count: outcome.excludedMatches })}
        </p>
      )}
      <details className="text-sm text-muted-foreground">
        <summary className="cursor-pointer">
          {t('entry.usedLetters', { count: outcome.usedLetters.length })}
        </summary>
        <div className="mt-2 grid gap-2">
          <LetterList letters={outcome.usedLetters} />
          <p>{t('entry.sentDetails')}</p>
          <p>
            {t('entry.provider', {
              provider: providerNames[provider],
              model,
            })}
          </p>
        </div>
      </details>
    </>
  )
}

function PrivateMatches({ letters }: { letters: QuestionLetter[] }) {
  const { t } = useTranslation('questions')
  return (
    <section className="grid gap-2">
      <h4 className="text-sm font-semibold">{t('entry.privateMatches')}</h4>
      <LetterList letters={letters} />
    </section>
  )
}

function SearchDetails({ search }: { search: QuestionSearch }) {
  const { t } = useTranslation('questions')
  const period = periodText(search.period)
  return (
    <details className="text-sm text-muted-foreground">
      <summary className="cursor-pointer">{t('search.summary')}</summary>
      <div className="mt-2 grid gap-1 break-words">
        {!search.criteria && (
          <p>{t(`search.fallback.${search.fallback ?? 'unknown'}`)}</p>
        )}
        <p>
          {search.words.length > 0
            ? t('search.words', { words: search.words.join(', ') })
            : t('search.noWords')}
        </p>
        <p>
          {period === null
            ? t('search.noPeriod')
            : t('search.period', { period })}
        </p>
        <p>
          {search.senderHint === null
            ? t('search.noSender')
            : t('search.sender', { hint: search.senderHint })}
        </p>
      </div>
    </details>
  )
}

/**
 * The sum as the server worked it out, in parts: the totals, what the sum
 * is based on (basis, period, senders), the payments listed and the notes
 * on what was left out. A sum PostFuchs could not work out (`unclear`)
 * shows no amount at all.
 */
function SumOutcome({ sum }: { sum: Sum }) {
  const { t } = useTranslation('questions')
  const headingId = useId()
  const unclear = unclearText(sum.unclear)
  return (
    <section
      aria-labelledby={headingId}
      className="grid min-w-0 gap-3 rounded-md border border-border px-3 py-3"
    >
      <h4 id={headingId} className="font-semibold">
        {t('sum.heading')}
      </h4>
      <p className="text-sm text-muted-foreground">{t('sum.byPostFuchs')}</p>
      {unclear !== null ? (
        <SumUnclear sum={sum} text={unclear} />
      ) : (
        <>
          <SumTotals sum={sum} />
          <SumBasis sum={sum} />
          <SumPayments sum={sum} />
          <SumNotes sum={sum} />
        </>
      )}
    </section>
  )
}

function SumUnclear({ sum, text }: { sum: Sum; text: string }) {
  const { t } = useTranslation('questions')
  return (
    <div className="grid gap-1 break-words">
      <p className="font-medium">{text}</p>
      {sum.unclear.includes('sender') && sum.senderHint !== null && (
        <p className="text-sm">
          {t('sum.unclearHint', { hint: sum.senderHint })}
        </p>
      )}
      <p className="text-sm">{t('sum.noAmounts')}</p>
      <p className="text-sm text-muted-foreground">{t('sum.unclearExample')}</p>
    </div>
  )
}

function TotalList({ totals }: { totals: Sum['totals'] }) {
  const { t } = useTranslation('questions')
  return (
    <ul className="grid gap-1">
      {totals.map((total) => (
        <li
          key={total.currency}
          className="flex min-w-0 flex-wrap items-baseline gap-x-2"
        >
          <span className="text-xl font-semibold tabular-nums">
            {formatAmount(total.amountCents, total.currency)}
          </span>
          <span className="text-sm text-muted-foreground">
            {t('sum.totalCount', { count: total.count })}
          </span>
        </li>
      ))}
    </ul>
  )
}

/** Paid and open: never added up, also not per currency. */
function TotalsApart({ sum }: { sum: Sum }) {
  const { t } = useTranslation('questions')
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <TotalsGroup label={t('sum.paidTotals')} totals={sum.paidTotals} />
        <TotalsGroup label={t('sum.openTotals')} totals={sum.openTotals} />
      </div>
      <p className="text-sm text-muted-foreground">{t('sum.notAdded')}</p>
    </>
  )
}

function TotalsGroup({
  label,
  totals,
}: {
  label: string
  totals: Sum['totals']
}) {
  const { t } = useTranslation('questions')
  const id = useId()
  return (
    <div role="group" aria-labelledby={id} className="grid min-w-0 gap-1">
      <p id={id} className="text-sm font-semibold">
        {label}
      </p>
      {totals.length > 0 ? (
        <TotalList totals={totals} />
      ) : (
        <p className="text-xl font-semibold">{t('sum.nothing')}</p>
      )}
    </div>
  )
}

/**
 * No payment fits: names only what limited the sum (sender, words, period,
 * status), as any of them can be the reason.
 */
function EmptySum({ sum }: { sum: Sum }) {
  const { t } = useTranslation('questions')
  const period = periodText(sum.period)
  const parts = [
    sum.senderHint !== null &&
      t('sum.emptyPart.sender', { hint: sum.senderHint }),
    (sum.basis === 'words' || sum.basis === 'sender-and-words') &&
      sum.words.length > 0 &&
      t('sum.emptyPart.words', { words: sum.words.join(', ') }),
    period !== null && t('sum.emptyPart.period', { period }),
    sum.status === 'paid' && t('sum.emptyPart.paid'),
    sum.status === 'open' && t('sum.emptyPart.open'),
  ].filter((part) => part !== false)
  return parts.length > 0
    ? t('sum.noneFor', { parts: parts.join(', ') })
    : t('sum.none')
}

function SumTotals({ sum }: { sum: Sum }) {
  const { t } = useTranslation('questions')
  const empty =
    sum.status === 'all'
      ? sum.paidTotals.length === 0 && sum.openTotals.length === 0
      : sum.totals.length === 0
  return (
    <>
      <p className="text-sm">{t(`sum.status.${sum.status}`)}</p>
      {empty ? (
        <p className="font-medium break-words">
          <EmptySum sum={sum} />
        </p>
      ) : sum.status === 'all' ? (
        <TotalsApart sum={sum} />
      ) : (
        <TotalList totals={sum.totals} />
      )}
      <p className="text-sm">
        {t('sum.paymentCount', { count: sum.paymentCount })}
      </p>
    </>
  )
}

/** Basis, period and senders; words, names and the hint as plain text. */
function SumBasis({ sum }: { sum: Sum }) {
  const { t } = useTranslation('questions')
  const period = periodText(sum.period)
  const hint = sum.senderHint
  return (
    <div className="grid gap-1 text-sm break-words">
      {sum.basis !== 'none' && (
        <p>
          {t(`sum.basis.${sum.basis}`, {
            words: sum.words.join(', '),
            hint: sum.senderHint ?? '',
          })}
        </p>
      )}
      <p>{period === null ? t('sum.noPeriod') : t('sum.period', { period })}</p>
      {hint === null ? (
        <p>{t('sum.allSenders')}</p>
      ) : (
        <>
          {sum.senders.length > 0 && (
            <p>
              {t('sum.senders', {
                names: sum.senders.map((sender) => sender.name).join(', '),
              })}
            </p>
          )}
          {sum.senders.length > 1 && <p>{t('sum.severalSenders', { hint })}</p>}
          {sum.recipientMatched && <p>{t('sum.recipientMatched', { hint })}</p>}
          {sum.senders.length === 0 && !sum.recipientMatched && (
            // The hint fits someone, only not in this period or state.
            <p className="font-medium">
              {t('sum.noSenderInSelection', { hint })}
            </p>
          )}
        </>
      )}
    </div>
  )
}

function SumPayments({ sum }: { sum: Sum }) {
  const { t } = useTranslation('questions')
  const paymentsId = useId()
  if (sum.payments.length === 0) return null
  return (
    <div className="grid min-w-0 gap-2">
      <p id={paymentsId} className="text-sm font-semibold">
        {t('sum.payments')}
      </p>
      <ul aria-labelledby={paymentsId} className="grid min-w-0 gap-2">
        {sum.payments.map((payment) => (
          <PaymentItem key={payment.paymentId} payment={payment} />
        ))}
      </ul>
      {sum.morePayments > 0 && (
        <p className="text-sm text-muted-foreground">
          {t('sum.morePayments', { count: sum.morePayments })}
        </p>
      )}
    </div>
  )
}

/** What matched but is not in the sum. */
function SumNotes({ sum }: { sum: Sum }) {
  const { t } = useTranslation('questions')
  const notes = [
    sum.privatePaymentsExcluded > 0 &&
      t('sum.privateExcluded', { count: sum.privatePaymentsExcluded }),
    sum.legacyPaymentsExcluded > 0 &&
      t('sum.legacyExcluded', { count: sum.legacyPaymentsExcluded }),
    sum.transfersWithoutLetterNotCounted > 0 &&
      t('sum.transfersWithoutLetter', {
        count: sum.transfersWithoutLetterNotCounted,
      }),
    sum.transfersWithDifferentAmount > 0 &&
      t('sum.transfersDifferent', { count: sum.transfersWithDifferentAmount }),
  ].filter((note) => note !== false)
  return (
    <>
      {notes.map((note) => (
        <p key={note} className="text-sm text-muted-foreground">
          {note}
        </p>
      ))}
    </>
  )
}

function PaymentItem({ payment }: { payment: QuestionSumPayment }) {
  const { t } = useTranslation('questions')
  return (
    <li className="grid min-w-0 gap-0.5 rounded-md border border-border px-3 py-2">
      <div className="flex min-w-0 flex-wrap justify-between gap-x-3">
        <span className="min-w-0 font-medium break-words">
          {payment.recipient}
        </span>
        <span className="font-medium whitespace-nowrap tabular-nums">
          {formatAmount(payment.amountCents, payment.currency)}
        </span>
      </div>
      <span className="text-sm text-muted-foreground">
        {payment.status === 'offen' && `${t('sum.open')} · `}
        {t(`sum.dateKind.${payment.dateKind}`, {
          date: formatDate(payment.date),
        })}
      </span>
      {/* A new tab keeps this page, and with it the sum. */}
      <ExternalLink
        href={`/ablage/${payment.letter.documentId}`}
        className="text-sm break-words text-foreground underline"
      >
        {payment.letter.subject ?? t('entry.noSubject')}
      </ExternalLink>
    </li>
  )
}

export function LetterList({ letters }: { letters: QuestionLetter[] }) {
  const { t } = useTranslation('questions')
  return (
    <ul className="grid gap-2">
      {letters.map((letter) => (
        <li
          key={letter.documentId}
          className="flex min-w-0 flex-wrap gap-x-2 rounded-md border border-border px-3 py-2"
        >
          {/* A new tab keeps this page, and with it the answer. */}
          <ExternalLink
            href={`/ablage/${letter.documentId}`}
            className="font-medium break-words text-foreground underline"
          >
            {letter.subject ?? t('entry.noSubject')}
          </ExternalLink>
          <span className="break-words text-muted-foreground">
            {letter.senderName ?? t('entry.unknownSender')}
          </span>
          {letter.letterDate !== null && (
            <span className="text-muted-foreground">
              {formatDate(letter.letterDate)}
            </span>
          )}
        </li>
      ))}
    </ul>
  )
}
