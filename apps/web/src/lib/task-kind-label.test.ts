import { afterEach, expect, it } from 'vitest'
import { setLanguage } from './i18n'
import { taskKindLabel } from './tasks'

afterEach(async () => {
  await setLanguage('de')
  localStorage.clear()
})

it('names every task kind in German and in English', async () => {
  const kinds = [
    'termin',
    'frist',
    'einreichen',
    'entscheiden',
    'sonstiges',
    'wiedervorlage',
  ] as const
  expect(kinds.map(taskKindLabel)).toEqual([
    'Termin',
    'Frist',
    'Einreichen',
    'Entscheiden',
    'Sonstiges',
    'Wiedervorlage',
  ])

  await setLanguage('en')
  expect(kinds.map(taskKindLabel)).toEqual([
    'Appointment',
    'Deadline',
    'Submit',
    'Decide',
    'Other',
    'Follow-up',
  ])
})
