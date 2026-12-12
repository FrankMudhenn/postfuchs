import { expect, it, onTestFinished, vi } from 'vitest'
import { runLiveAnalysis } from '../scripts/live-analysis.js'
import { createOpenAiExtractor } from '../src/analysis/index.js'
import { Secret } from '../src/config.js'
import { fakeAnthropic } from './fake-anthropic.js'
import { openAiResponse } from './fake-openai.js'
import { letters } from './letters/letters.js'

function replaysInvoice(amount: string) {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  onTestFinished(() => log.mockRestore())
  const model = 'gpt-6.2-sol'
  const fake = fakeAnthropic(
    openAiResponse(
      {
        ...letters.rechnung.expected,
        subject: 'Rechnung der Stadtwerke',
        summary: 'Für die Rechnung sind 123,45 Euro fällig.',
        keywords: ['strom', 'rechnung'],
        payment: { ...letters.rechnung.expected.payment, amount },
      },
      { model },
    ),
    openAiResponse(letters.mahnung.expected, { model }),
    openAiResponse(letters.versicherung.expected, { model }),
    openAiResponse(letters.werbung.expected, { model }),
  )
  const extractor = createOpenAiExtractor({
    apiKey: new Secret('test-key-not-real'),
    model,
    fetch: fake.fetch,
  })
  return { log, extractor }
}

it('fails the live analysis when the extracted amount differs', async () => {
  const { log, extractor } = replaysInvoice('312.45')
  expect(await runLiveAnalysis(extractor)).toBe(1)
  expect(log).toHaveBeenCalledWith('  payment.amount: abweichend')
})

it('succeeds with matching facts and free wording and prices the OpenAI preset model', async () => {
  const { log, extractor } = replaysInvoice('123.45')
  expect(await runLiveAnalysis(extractor)).toBe(0)
  expect(log).toHaveBeenCalledWith('  payment.amount: OK')
  expect(log).toHaveBeenCalledWith('  subject: abweichend (Hinweis)')
  expect(log).toHaveBeenCalledWith('  summary: abweichend (Hinweis)')
  expect(log).toHaveBeenCalledWith('  keywords: abweichend (Hinweis)')
  expect(log).toHaveBeenCalledWith('Geschätzte Kosten: 0,00694\u00a0$')
  expect(log).toHaveBeenCalledWith('\nGeschätzte Gesamtkosten: 0,02778\u00a0$')
})
