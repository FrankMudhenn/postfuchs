import {
  apiErrorKinds,
  backupIssueMessages,
  backupPasswordInvalidMessage,
  calendarIssueMessages,
  inputIssueMessages,
  invalidInputMessage,
  type ApiErrorBody,
  type ApiErrorCode,
  type ApiErrorKind,
  type ApiErrorParams,
} from '@postfuchs/shared'
import type { FastifyReply } from 'fastify'
import { processingApiMessages } from './ingestion/errors.js'

/**
 * The German text of every error code (#133), with `{{name}}` for a
 * parameter. It goes along as `message` for pages loaded before the codes
 * existed; current pages show the text for the code in their own language.
 * Each text is word for word the one in apps/web/src/locales/de/errors.json
 * (checked by scripts/api-errors.test.ts).
 */
export const germanErrorMessages: Record<ApiErrorCode, string> = {
  // General
  'invalid-input': invalidInputMessage,
  'invalid-request': 'Ungültige Anfrage.',
  'malformed-http': 'Ungültige HTTP-Anfrage.',
  'outdated-page': 'PostFuchs wurde aktualisiert. Bitte lade die Seite neu.',
  'page-not-found': 'Die angeforderte Seite wurde nicht gefunden.',
  'rate-limited':
    'Zu viele Versuche. Bitte warte einige Minuten und versuche es dann erneut.',
  'request-failed': 'Die Anfrage konnte nicht verarbeitet werden.',
  'server-error': 'Interner Serverfehler.',
  'https-required':
    'PostFuchs ist nur über https erreichbar. Bitte öffne PostFuchs über seine https-Adresse.',
  // Auth
  'csrf-invalid':
    'Die Anfrage wurde aus Sicherheitsgründen abgelehnt. Bitte lade die Seite neu.',
  'sign-in-required': 'Bitte melde dich an.',
  'already-set-up': 'Das erste Konto ist bereits eingerichtet.',
  'wrong-setup-code':
    'Der Einrichtungscode ist falsch. Es gilt nur der zuletzt im Protokoll ausgegebene Code oder der, den du beim Start selbst gesetzt hast.',
  'session-expired': 'Die Sitzung ist abgelaufen. Bitte lade die Seite neu.',
  'invalid-credentials': 'Benutzername oder Passwort ist falsch.',
  'wrong-password': 'Das aktuelle Passwort ist falsch.',
  'username-taken': 'Diesen Benutzernamen gibt es schon.',
  'account-not-found': 'Das Konto wurde nicht gefunden.',
  'last-account': 'Das letzte Konto kann nicht entfernt werden.',
  // Documents and Uploads
  ...processingApiMessages,
  'letter-not-found': 'Der Brief wurde nicht gefunden.',
  'file-unavailable': 'Die Datei zu diesem Brief ist nicht verfügbar.',
  'analysis-settings-changed':
    'Die KI-Einstellungen haben sich geändert oder PostFuchs wurde neu gestartet. Lade die Einstellungen neu und bestätige noch einmal.',
  'changed-letter':
    'Der Brief wurde inzwischen geändert. Sieh ihn dir noch einmal an.',
  'letter-processing':
    'Der Brief wird gerade verarbeitet. Bitte versuche es später.',
  'held-for-pages':
    'Der Brief ist wegen seiner Seitenzahl angehalten. Wähle am Brief „Trotzdem verarbeiten“.',
  'no-failure': 'Bei diesem Brief ist nichts fehlgeschlagen.',
  'private-letter':
    'Briefe aus dem Ordner „privat“ werden nie an die KI geschickt.',
  'ai-key-missing':
    'Für die Auswertung fehlt ein KI-Schlüssel. Du kannst ihn in den Einstellungen eintragen.',
  'letter-analyzing': 'Der Brief wird gerade ausgewertet.',
  'ocr-failed':
    'Die Texterkennung dieses Briefs ist fehlgeschlagen. Bitte nutze zuerst „Erneut versuchen“.',
  'ocr-pending':
    'Der Text dieses Briefs ist noch nicht erkannt. Bitte versuche es später.',
  'filed-without-analysis':
    'Dieser Brief ist ohne Analyse abgelegt. Mit „Rückgängig“ holst du ihn zurück.',
  'not-awaiting-analysis':
    'Dieser Brief wartet gerade nicht auf die Auswertung.',
  'not-held-for-pages':
    'Dieser Brief ist gerade nicht wegen seiner Seitenzahl angehalten.',
  'ocr-running': 'Die Texterkennung läuft noch. Versuch es gleich noch einmal.',
  'cannot-file-without-analysis':
    'Dieser Brief kann nicht ohne Analyse abgelegt werden.',
  'not-filed-without-analysis': 'Dieser Brief ist nicht ohne Analyse abgelegt.',
  'cannot-mark-private': 'Dieser Brief kann nicht als privat markiert werden.',
  'page-render-busy':
    'Gerade werden viele Seiten vergrößert. Bitte versuche es gleich noch einmal.',
  'sender-name-required': 'Bitte gib den Namen des Absenders an.',
  'sender-gone': 'Den Absender gibt es nicht mehr.',
  'case-not-found': 'Der Vorgang wurde nicht gefunden.',
  'contract-not-found': 'Der Vertrag wurde nicht gefunden.',
  'folder-not-found': 'Der Ordner wurde nicht gefunden.',
  'tag-unavailable':
    'Dieses Schlagwort ist nicht mehr verfügbar. Wähle die Zuordnung erneut.',
  'payment-not-found': 'Die Zahlung wurde nicht gefunden.',
  'pdf-too-large':
    'Die Datei ist zu groß. Erlaubt sind höchstens {{maxMb}} MB.',
  'photos-too-large':
    'Die Fotos sind zusammen zu groß. Erlaubt sind höchstens {{maxMb}} MB je Brief.',
  'empty-pdf': 'Die Datei ist leer.',
  'no-photos': 'Es wurden keine Fotos geschickt.',
  'intake-unavailable':
    'Der Eingangsordner ist gerade nicht erreichbar. Bitte versuche es später.',
  'intake-blocked':
    'PostFuchs kann aus diesem Eingangsordner gerade keine Briefe übernehmen, weil er dort nicht schreiben darf oder sein Übergabeordner „{{handoverDirectory}}“ unbrauchbar ist. Bitte prüfe die Rechte des Ordners.',
  'incomplete-photos':
    'Die Fotos sind nicht vollständig angekommen. Bitte versuche es noch einmal.',
  'too-many-photos': 'Ein Brief darf höchstens {{maxPages}} Fotos haben.',
  'photo-not-image':
    'Foto {{page}}: Die Datei ist kein unterstütztes Bild. PostFuchs nimmt Fotos als JPEG, PNG oder WebP an.',
  'photo-heic':
    'Foto {{page}}: HEIC-Fotos kann PostFuchs noch nicht lesen. Stell die Kamera am Handy auf JPEG um („Kompatibel“ statt „Hohe Effizienz“) oder wähle ein anderes Foto.',
  'photo-too-large':
    'Foto {{page}}: Das Foto ist zu groß. Erlaubt sind höchstens {{maxMb}} MB je Foto.',
  'photo-too-many-pixels':
    'Foto {{page}}: Das Foto hat zu viele Bildpunkte. Erlaubt sind höchstens {{maxMegapixels}} Megapixel.',
  'photo-unreadable':
    'Foto {{page}}: Das Foto ist beschädigt und kann nicht gelesen werden.',
  'legacy-folder-missing':
    'Für den Altbestand ist kein Eingangsordner eingerichtet. Lade den Brief normal hoch und lege ihn danach auf seiner Seite in den Altbestand.',
  'storage-full':
    'Auf dem Server ist kaum noch Platz. PostFuchs nimmt deshalb gerade keine neuen Briefe an, damit keiner halb abgelegt wird. Unter „Speicher und Sicherung“ siehst du, wie viel frei ist.',
  'invalid-iban':
    'Die IBAN ist ungültig: Länge oder Prüfziffer stimmen nicht. Bitte vergleiche sie mit dem Brief.',
  'payment-exists':
    'Dieser Brief hat schon eine Zahlung. Korrigiere sie, statt eine zweite anzulegen.',
  // Payments and Transfers
  'letter-deleted':
    'Der Brief zu dieser Zahlung liegt im Papierkorb oder ist gelöscht. Sie lässt sich deshalb nicht ändern.',
  'remainder-changed':
    'Die Angaben zu dieser Zahlung haben sich inzwischen geändert. Bitte lade die Seite neu und prüfe den Restbetrag noch einmal.',
  'crossed-changed':
    'Der Hinweis zu dieser Mahnung oder die Zahlung hat sich inzwischen geändert. Bitte lade die Seite neu und prüfe die Angaben.',
  'different-payees':
    'Eine Überweisung geht an einen einzigen Empfänger: Die Zahlungen müssen denselben Absender und Gläubiger, dieselbe Bankverbindung und dieselbe Währung haben.',
  'transfer-not-found': 'Die Überweisung wurde nicht gefunden.',
  'future-payment-date': 'Das Zahlungsdatum darf nicht in der Zukunft liegen.',
  'changed-meanwhile':
    'Mindestens eine Zahlung wurde inzwischen geändert. Bitte lade die Liste neu und versuche es noch einmal.',
  'payment-changed':
    'Die Zahlung wurde inzwischen geändert, etwa durch eine neue Analyse. Bitte lade die Seite neu und prüfe die Angaben noch einmal.',
  'payment-settled':
    'Diese Zahlung ist schon abgehakt. Betrag, Bankverbindung und die übrigen Angaben lassen sich erst nach „Wieder öffnen“ ändern.',
  'deferral-reason-required':
    'Wenn die Frist geklärt ist, gib bitte einen Grund an.',
  'deferral-date-past': 'Das Datum muss nach heute liegen.',
  'deferral-date-far': 'Das Datum liegt zu weit in der Zukunft.',
  'deferral-changed':
    'Die Zurückstellung wurde inzwischen geändert. Bitte prüfe die Angaben und versuche es noch einmal.',
  'payment-state-required':
    'Der bisherige Stand der Zahlungen fehlt oder ist unvollständig. Bitte die Seite neu laden.',
  'transfer-page-outdated':
    'Die Seite zum Eintragen von Überweisungen wurde aktualisiert. Bitte lade die Seite neu.',
  'sender-not-found': 'Der Absender wurde nicht gefunden.',
  'transfer-changed':
    'Diese Überweisung wurde inzwischen mit anderen Angaben eingetragen. Bitte lade die Seite neu.',
  'transfer-undone':
    'Diese Überweisung wurde inzwischen rückgängig gemacht. Bitte lade die Seite neu.',
  'transfer-letter-deleted':
    'Ein Brief dieser Überweisung liegt im Papierkorb oder ist gelöscht. Ihre Zahlungen lassen sich deshalb nicht wieder öffnen.',
  'transfer-or-payment-not-found':
    'Die Überweisung oder die Zahlung wurde nicht gefunden.',
  'transfer-full':
    'Eine Überweisung deckt höchstens {{maxPayments}} Zahlungen ab.',
  // Senders
  'sender-name-taken':
    'Diesen Namen hat schon ein anderer Absender. Führe die beiden zusammen, wenn es derselbe ist.',
  'merge-same-sender':
    'Ein Absender lässt sich nicht mit sich selbst zusammenführen.',
  'merge-sender-not-found':
    'Der Absender zum Zusammenführen wurde nicht gefunden.',
  'main-sender-name':
    'Das ist der Name des Absenders selbst; abtrennen lassen sich nur weitere Schreibweisen.',
  'alias-not-found': 'Diese Schreibweise gibt es bei diesem Absender nicht.',
  'alias-taken':
    'Diese Schreibweise gehört schon zu einem anderen Absender. Führe die beiden zusammen, wenn es derselbe ist.',
  'sender-invalid-iban': 'Die IBAN ist nicht gültig.',
  // Folders
  'folder-name-taken': 'Dieser Name ist schon vergeben.',
  'shelf-already-set-up': 'Dein Regal ist bereits eingerichtet.',
  'rule-not-found': 'Die Regel wurde nicht gefunden.',
  'rule-exists': 'Diese Regel gibt es schon.',
  // Notes and History
  'entry-not-found': 'Der Eintrag wurde nicht gefunden.',
  'future-time': 'Der Zeitpunkt darf nicht in der Zukunft liegen.',
  'follow-up-past': 'Die Wiedervorlage darf nicht in der Vergangenheit liegen.',
  'follow-up-far':
    'Die Wiedervorlage darf höchstens zehn Jahre in der Zukunft liegen.',
  'recorded-entry':
    'Diesen Eintrag hat PostFuchs selbst angelegt; er lässt sich nicht ändern.',
  'follow-up-done':
    'Die Wiedervorlage ist schon erledigt. Bitte lade die Seite neu.',
  'follow-up-changed':
    'Die Wiedervorlage wurde inzwischen geändert. Bitte prüfe die Angaben und versuche es noch einmal.',
  'note-changed':
    'Die Notiz wurde inzwischen geändert. Bitte prüfe die Angaben und versuche es noch einmal.',
  // Contracts
  'provider-required': 'Bitte gib den Namen des Anbieters an.',
  'merge-same-contract':
    'Ein Vertrag lässt sich nicht mit sich selbst zusammenführen.',
  'merge-contract-not-found':
    'Der Vertrag zum Zusammenführen wurde nicht gefunden.',
  // Tasks
  'task-not-found': 'Die Aufgabe wurde nicht gefunden.',
  'task-date-far': 'Das Datum darf höchstens zehn Jahre in der Zukunft liegen.',
  'task-not-open': 'Diese Aufgabe ist nicht offen. Bitte lade die Seite neu.',
  'task-date-missing': 'Diese Aufgabe hat kein Datum.',
  'task-from-note': 'Diese Wiedervorlage änderst du an ihrer Notiz im Verlauf.',
  'task-conflict':
    'Die Aufgabe wurde inzwischen geändert. Bitte lade die Seite neu und prüfe sie noch einmal.',
  'task-changed':
    'Die Aufgabe wurde inzwischen geändert. Bitte prüfe die Angaben und versuche es noch einmal.',
  'task-letter-deleted': 'Der Brief liegt im Papierkorb oder wurde gelöscht.',
  // Trash
  'in-trash': 'Dieser Brief liegt im Papierkorb.',
  'trash-letters-changed':
    'Mindestens ein Brief wurde inzwischen geändert oder ist nicht mehr da. Bitte lade die Seite neu und versuche es noch einmal.',
  'trash-letter-processing':
    'Ein Brief wird gerade noch verarbeitet. Bitte versuch es in einer Minute noch einmal.',
  'trash-letter-rescanned':
    'Ein Brief wurde gerade erneut eingescannt. Sieh ihn dir im Papierkorb an und lösche dann noch einmal.',
  'purge-incomplete':
    'Nicht alle Briefe ließen sich vollständig löschen. Im Papierkorb steht bei ihnen „Wird gelöscht“; PostFuchs versucht es jede Stunde erneut.',
  // Settings and AI
  'ai-key-changed':
    'Der Schlüssel wurde inzwischen geändert, deshalb hat PostFuchs nichts gelöscht. Sieh dir den neuen Stand an und lösche ihn bei Bedarf noch einmal.',
  'analysis-release-changed':
    'Die wartenden Briefe oder die Einstellungen haben sich geändert. Prüfe den neuen Stand, bevor du es erneut versuchst.',
  'analysis-hold-changed':
    'Der Stand der Analyse hat sich inzwischen geändert, deshalb hat PostFuchs keinen Brief geschickt. Sieh dir den neuen Stand an, bevor du es erneut versuchst.',
  'analysis-hold-not-released':
    'Der Brief kann gerade nicht geschickt werden, zum Beispiel weil sein Text noch einmal gelesen wird. PostFuchs hat ihn nicht geschickt. Versuch es später noch einmal.',
  // Questions about the letters
  'question-ai-key-missing':
    'Für Fragen an deine Briefe fehlt ein KI-Schlüssel. Du kannst ihn in den Einstellungen eintragen.',
  'question-held':
    'Die Analyse ist gerade angehalten (siehe Einstellungen → KI). Solange schickt PostFuchs auch keine Fragen los.',
  'question-provider-auth':
    'Der KI-Anbieter hat den Schlüssel abgelehnt. Bitte prüfe ihn in den Einstellungen.',
  'question-provider-billing':
    'Beim KI-Anbieter ist das Guthaben aufgebraucht oder eine Ausgabengrenze erreicht.',
  'question-provider-busy':
    'Der KI-Anbieter ist gerade ausgelastet. Bitte versuch es in einigen Minuten noch einmal.',
  'question-provider-unreachable':
    'Der KI-Anbieter ist gerade nicht erreichbar oder hat nicht rechtzeitig geantwortet. Bitte versuch es später noch einmal.',
  'question-provider-refused': 'Der KI-Anbieter hat die Frage abgelehnt.',
  'question-model-unavailable':
    'Das eingestellte Modell ist beim KI-Anbieter nicht verfügbar. Bitte prüfe den Modellnamen in den Einstellungen.',
  'question-provider-failed':
    'Der KI-Anbieter hat keine brauchbare Antwort geliefert. Bitte versuch es noch einmal.',
  'question-history-not-found': 'Diesen Eintrag im Verlauf gibt es nicht mehr.',
  // Backup
  'backup-host-invalid': backupIssueMessages['backup-host-invalid'],
  'backup-username-invalid': backupIssueMessages['backup-username-invalid'],
  'backup-path-invalid': backupIssueMessages['backup-path-invalid'],
  'backup-path-dot': backupIssueMessages['backup-path-dot'],
  'backup-share-required': backupIssueMessages['backup-share-required'],
  'backup-share-invalid': backupIssueMessages['backup-share-invalid'],
  'backup-password-invalid': backupPasswordInvalidMessage,
  'smb-password-leading-space':
    backupIssueMessages['smb-password-leading-space'],
  'backup-path-required': backupIssueMessages['backup-path-required'],
  'backup-outside-home-network':
    'PostFuchs sichert nur auf ein Gerät im Heimnetz (etwa {{exampleAddress}}). Diese Adresse liegt außerhalb.',
  'backup-nas-required': 'Bitte gib die Angaben zum NAS an.',
  'backup-target-required': 'Richte zuerst einen Sicherungsweg ein.',
  'backup-folder-missing':
    'Für „Ordner auf dem Server“ ist kein Sicherungsordner eingerichtet ({{settingName}}).',
  'backup-host-not-configured':
    'Bitte speichere zuerst Adresse und Port des NAS.',
  'backup-host-outside-home-network':
    'Die Adresse des NAS liegt nicht im Heimnetz. PostFuchs sichert nur auf ein Gerät im eigenen Netz.',
  'backup-negotiation-failed':
    'Das NAS hat geantwortet, aber PostFuchs und das NAS haben kein gemeinsames sicheres Verfahren gefunden. Das NAS bietet vermutlich nur veraltete Verfahren an.',
  'backup-ssh-unreachable':
    'Das NAS hat nicht geantwortet. Prüfe Adresse und Port, und ob das NAS eingeschaltet ist und SSH erlaubt.',
  'host-key-changed':
    'Dieser Schlüssel ist nicht der zuletzt abgerufene. Bitte rufe den Schlüssel des NAS noch einmal ab und vergleiche ihn.',
  'backup-tls-not-configured':
    'Bitte speichere zuerst Adresse und Port des NAS mit eingeschalteter Verschlüsselung.',
  'ftps-unavailable': 'Das NAS bietet kein FTP mit Verschlüsselung (FTPS) an.',
  'backup-tls-unreachable':
    'Das NAS hat nicht geantwortet. Prüfe Adresse und Port, und ob das NAS eingeschaltet ist und die gewählte Verbindung erlaubt.',
  'certificate-changed':
    'Dieses Zertifikat ist nicht das zuletzt abgerufene. Bitte rufe das Zertifikat des NAS noch einmal ab und vergleiche es.',
  'backup-running': 'Eine Sicherung läuft gerade schon.',
  'backup-incomplete':
    'Die Sicherung ist noch nicht vollständig eingerichtet. Bitte prüfe die Angaben oben.',
  // Scanner
  'scanner-account-not-found': 'Dieses Scanner-Konto gibt es nicht.',
  'unknown-host-key': 'Unbekannter Schlüssel.',
  // Calendar and CalDAV
  'calendar-username-colon': calendarIssueMessages['calendar-username-colon'],
  'calendar-input-invalid': calendarIssueMessages['calendar-input-invalid'],
  'calendar-address-invalid':
    'Die Adresse muss mit https:// beginnen und darf keinen Benutzernamen oder kein Passwort enthalten. Der Kalender muss zum selben Dienst gehören.',
  'calendar-required':
    'Bitte teste zuerst die Verbindung und wähle einen Kalender.',
  'calendar-password-required':
    'Bitte gib das Passwort ein. Ein gespeichertes Passwort gilt nur für dieselbe Adresse und denselben Benutzernamen.',
  'calendar-old-entries':
    'Im bisherigen Kalender stehen noch Einträge von PostFuchs. Entferne sie zuerst oder bestätige, dass sie dort bleiben sollen.',
  'calendar-removing':
    'PostFuchs entfernt gerade seine Einträge aus dem Kalender. Bitte warte, bis das fertig ist.',
  // Input checks of the shared schemas, run by the web app
  ...inputIssueMessages,
}

/** Fills `{{name}}` in a text; a missing value leaves the placeholder. */
export function fillPlaceholders(text: string, params?: ApiErrorParams) {
  if (!params) return text
  return text.replace(
    /\{\{\s*([\w.]+)\s*\}\}/gu,
    (placeholder, name: string) =>
      Object.hasOwn(params, name) ? String(params[name]) : placeholder,
  )
}

export interface ApiErrorOptions {
  /** Values the text names. Never letter content or user input, unless the
   * text has always shown it. */
  params?: ApiErrorParams
  /** A code the web app acts on (kept from before #133); `code` then
   * becomes the `messageCode`. */
  kind?: ApiErrorKind
  /** Further fields the answer has always carried, e.g. a conflict's data. */
  extra?: Record<string, unknown>
}

function isKind(code: string): code is ApiErrorKind {
  return (apiErrorKinds as readonly string[]).includes(code)
}

/** The body of an error answer: code, parameters and the German text. */
export function errorBody(
  code: ApiErrorCode,
  { params, kind, extra }: ApiErrorOptions = {},
): ApiErrorBody & Record<string, unknown> {
  return {
    ...extra,
    // Codes the app acts on name their text apart, also where the text has
    // the same code, so the app never mistakes an action code for a text.
    ...(kind || isKind(code)
      ? { code: kind ?? code, messageCode: code }
      : { code }),
    ...(params ? { params } : {}),
    message: fillPlaceholders(germanErrorMessages[code], params),
  }
}

/** Answers with an error: `reply.code(status).send(errorBody(...))`. */
export function sendError(
  reply: FastifyReply,
  status: number,
  code: ApiErrorCode,
  options?: ApiErrorOptions,
) {
  return reply.code(status).send(errorBody(code, options))
}
