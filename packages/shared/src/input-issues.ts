import type { ApiErrorCode } from './api-errors.js'

/**
 * The German texts of the input checks in the shared schemas that the web
 * app runs itself before sending (#133). Each schema uses the text from
 * here; the page looks up the code for the text and shows it in the user's
 * language (apps/web/src/lib/input-issues.ts). One text, one code.
 */
export const inputIssueMessages = {
  'username-invalid':
    'Der Benutzername muss 3 bis 32 Zeichen lang sein und darf nur Buchstaben (A–Z), Ziffern, Punkte, Unterstriche und Bindestriche enthalten.',
  'password-too-short': 'Das Passwort muss mindestens 10 Zeichen lang sein.',
  'password-too-long': 'Das Passwort darf höchstens 256 Zeichen lang sein.',
  'display-name-required': 'Bitte gib einen Anzeigenamen ein.',
  'display-name-too-long':
    'Der Anzeigename darf höchstens 60 Zeichen lang sein.',
  'display-name-invalid': 'Der Anzeigename enthält unerlaubte Zeichen.',
  'display-name-not-visible':
    'Der Anzeigename muss mindestens einen Buchstaben oder eine Ziffer enthalten.',
  'scanner-password-invalid':
    'Das Passwort muss 12 bis 32 Zeichen lang sein und darf nur Buchstaben (A–Z), Ziffern und Satzzeichen enthalten, keine Leerzeichen und keine Umlaute.',
  'ai-model-invalid':
    'Der Modellname darf nur Buchstaben, Ziffern, Punkte, Doppelpunkte, Unterstriche und Bindestriche enthalten (höchstens 100 Zeichen).',
  'ai-key-invalid':
    'Der Schlüssel muss 20 bis 512 Zeichen lang sein und darf keine Leerzeichen oder Umlaute enthalten.',
} as const satisfies Partial<Record<ApiErrorCode, string>>

export type InputIssueCode = keyof typeof inputIssueMessages

/** The code of an input check text from the table above, if it is one. */
export function inputIssueCode(message: string): InputIssueCode | undefined {
  return (Object.keys(inputIssueMessages) as InputIssueCode[]).find(
    (code) => inputIssueMessages[code] === message,
  )
}
