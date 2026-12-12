import {
  accountDeactivateSchema,
  aiApiKeySchema,
  aiModelSchema,
  credentialsSchema,
  displayNameChangeSchema,
  scannerAccountCreateSchema,
  scannerPasswordSchema,
} from '@postfuchs/shared'
import { afterEach, expect, it } from 'vitest'
import { setLanguage } from '@/lib/i18n'
import { inputIssueText } from '@/lib/input-issues'

afterEach(async () => {
  localStorage.clear()
  await setLanguage('de')
})

function firstIssue(result: {
  success: boolean
  error?: { issues: { message: string }[] }
}) {
  expect(result.success).toBe(false)
  return result.error?.issues[0]
}

const checks = [
  [
    () => aiApiKeySchema.safeParse('too short'),
    'Der Schlüssel muss 20 bis 512 Zeichen lang sein und darf keine Leerzeichen oder Umlaute enthalten.',
    'The key must be 20 to 512 characters long, with no spaces or accented letters.',
  ],
  [
    () => aiModelSchema.safeParse('model name with spaces'),
    'Der Modellname darf nur Buchstaben, Ziffern, Punkte, Doppelpunkte, Unterstriche und Bindestriche enthalten (höchstens 100 Zeichen).',
    'The model name can only contain letters, numbers, full stops, colons, underscores and hyphens (up to 100 characters).',
  ],
  [
    () => accountDeactivateSchema.safeParse({ currentPassword: 'short' }),
    'Das Passwort muss mindestens 10 Zeichen lang sein.',
    'The password must be at least 10 characters long.',
  ],
  [
    () =>
      accountDeactivateSchema.safeParse({ currentPassword: 'x'.repeat(257) }),
    'Das Passwort darf höchstens 256 Zeichen lang sein.',
    'The password can be up to 256 characters long.',
  ],
  [
    () => displayNameChangeSchema.safeParse({ displayName: ' ' }),
    'Bitte gib einen Anzeigenamen ein.',
    'Please enter a display name.',
  ],
  [
    () => displayNameChangeSchema.safeParse({ displayName: 'x'.repeat(61) }),
    'Der Anzeigename darf höchstens 60 Zeichen lang sein.',
    'The display name can be up to 60 characters long.',
  ],
  [
    () => displayNameChangeSchema.safeParse({ displayName: 'Ann‮a' }),
    'Der Anzeigename enthält unerlaubte Zeichen.',
    'The display name contains characters you cannot use.',
  ],
  [
    () => displayNameChangeSchema.safeParse({ displayName: '---' }),
    'Der Anzeigename muss mindestens einen Buchstaben oder eine Ziffer enthalten.',
    'The display name must include at least one letter or number.',
  ],
  [
    () =>
      credentialsSchema.safeParse({ username: 'a', password: 'x'.repeat(10) }),
    'Der Benutzername muss 3 bis 32 Zeichen lang sein und darf nur Buchstaben (A–Z), Ziffern, Punkte, Unterstriche und Bindestriche enthalten.',
    'The username must be 3 to 32 characters long. Use only letters (A–Z), numbers, full stops, underscores and hyphens.',
  ],
  [
    () =>
      scannerAccountCreateSchema.safeParse({
        username: 'scanner büro',
        password: 'x'.repeat(12),
      }),
    'Der Benutzername muss 3 bis 32 Zeichen lang sein und darf nur Buchstaben (A–Z), Ziffern, Punkte, Unterstriche und Bindestriche enthalten.',
    'The username must be 3 to 32 characters long. Use only letters (A–Z), numbers, full stops, underscores and hyphens.',
  ],
  [
    () => scannerPasswordSchema.safeParse('kurz'),
    'Das Passwort muss 12 bis 32 Zeichen lang sein und darf nur Buchstaben (A–Z), Ziffern und Satzzeichen enthalten, keine Leerzeichen und keine Umlaute.',
    'The password must be 12 to 32 characters long. Use only letters (A–Z), numbers and punctuation, with no spaces or accented letters.',
  ],
] as const

it.each(checks)(
  'shows the input check of a shared schema in German and in English (%#)',
  async (parse, german, english) => {
    expect(inputIssueText(firstIssue(parse()), 'fallback')).toBe(german)
    await setLanguage('en')
    expect(inputIssueText(firstIssue(parse()), 'fallback')).toBe(english)
  },
)

it('shows a text without a code as it is, and the fallback without an issue', async () => {
  await setLanguage('en')
  expect(inputIssueText({ message: 'Etwas anderes.' }, 'fallback')).toBe(
    'Etwas anderes.',
  )
  expect(inputIssueText(undefined, 'Check your input.')).toBe(
    'Check your input.',
  )
})
