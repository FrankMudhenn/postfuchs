import type { AnalysisErrorCode } from './errors.js'
import { maxPdfBytes } from './read-pdf.js'

/**
 * What a failed analysis means, in words the household understands. With
 * automatic analysis off (#170), nothing is retried by itself: the texts
 * point to "Erneut versuchen" instead of promising a retry.
 */
export function analysisErrorMessage(
  code: AnalysisErrorCode | null,
  automatic = true,
  /** An earlier version of the letter already went to a provider. */
  sentBefore = false,
): string {
  // Not sent this time, but maybe before (e.g. analysed, then a new text
  // recognition without a searchable copy): the text must not say "never".
  const earlier = sentBefore
    ? ' Eine frühere Fassung hatte PostFuchs schon an die KI geschickt; das lässt sich nicht zurückholen.'
    : ''
  switch (code) {
    case 'auth':
      return 'Der KI-Anbieter hat den Schlüssel abgelehnt oder ihm fehlen Rechte. Bitte prüfe ihn unter „Einstellungen“.'
    case 'billing':
      return `Beim KI-Anbieter ist das Guthaben aufgebraucht oder eine Ausgabengrenze erreicht (oder es fehlt ein Zahlungsmittel). Die übrigen Briefe warten so lange. ${automatic ? 'PostFuchs versucht es mit diesem Brief später von selbst erneut, spätestens nach einem Tag; nach dem Aufladen geht es mit „Erneut versuchen“ sofort weiter.' : 'Nach dem Aufladen startest du die Analyse mit „Erneut versuchen“.'}`
    case 'model_unavailable':
      return 'Das eingestellte Modell ist beim KI-Anbieter nicht verfügbar. Bitte prüfe es unter „Einstellungen“.'
    case 'rate_limit':
      return `Der KI-Anbieter nimmt gerade keine weiteren Anfragen an. ${retryLater(automatic)}`
    case 'network':
    case 'timeout':
      return `Der KI-Anbieter war nicht erreichbar. ${retryLater(automatic)}`
    case 'unreachable':
      return `PostFuchs konnte keine Verbindung zum KI-Anbieter aufbauen. Der Brief ist nicht angekommen. ${retryUndelivered(automatic)}`
    case 'overloaded':
      return `Der KI-Anbieter ist gerade überlastet und hat den Brief nicht angenommen. ${retryUndelivered(automatic)}`
    case 'server_error':
      return `Der KI-Anbieter meldete eine Störung. ${retryLater(automatic)}`
    case 'refusal':
      return 'Der KI-Anbieter hat die Auswertung dieses Briefs abgelehnt. Mit „Erneut versuchen“ sendest du den Brief noch einmal. Dabei können erneut Kosten entstehen.'
    case 'bad_request':
      return 'Der KI-Anbieter hat die Anfrage abgelehnt, etwa wegen des eingestellten Modells oder der Datei.'
    case 'request_format':
      return `Der KI-Anbieter hat die Anfrage abgelehnt, weil ihr Aufbau nicht zu seinen Regeln passt (Fehlerart: Anfrageformat). Das liegt nicht an diesem Brief, sondern an PostFuchs oder am eingestellten Modell. PostFuchs schickt den Brief deshalb nicht von selbst noch einmal und wartet auch mit den übrigen Briefen, auch über einen Neustart hinweg; ${automatic ? 'nach einem Wechsel von Anbieter oder Modell versucht er es wieder, nach einem Update von PostFuchs hilft „Erneut versuchen“.' : 'nach einem Wechsel von Anbieter oder Modell oder einem Update von PostFuchs startest du die Analyse mit „Erneut versuchen“.'}`
    case 'apply_failed':
      return 'Die Antwort des KI-Anbieters konnte nicht gespeichert werden. Mit „Erneut versuchen“ sendest du den Brief noch einmal. Dabei können erneut Kosten entstehen.'
    case 'preflight_failed':
      return 'PostFuchs konnte die Analyse nicht vorbereiten. Der Brief blieb bei diesem Versuch auf diesem Gerät.'
    case 'response_failed':
      return 'Der KI-Anbieter hat die Analyse begonnen, aber kein Ergebnis geliefert. Mit „Erneut versuchen“ sendest du den Brief noch einmal. Dabei können erneut Kosten entstehen.'
    case 'receipt_unknown':
      return 'Es ist unklar, ob der KI-Anbieter den Brief erhalten hat. Dabei können bereits Kosten entstanden sein. Mit „Erneut versuchen“ sendest du den Brief noch einmal.'
    case 'request_interrupted':
      return 'Die Analyse wurde nach Beginn der Übertragung unterbrochen. Der KI-Anbieter kann dafür bereits Kosten berechnet haben, auch wenn PostFuchs keinen Verbrauch gespeichert hat. Mit „Erneut versuchen“ sendest du den Brief noch einmal.'
    case 'invalid_output':
      return 'Die Antwort des KI-Anbieters war unbrauchbar. Mit „Erneut versuchen“ sendest du den Brief noch einmal. Dabei können erneut Kosten entstehen.'
    case 'max_tokens':
      return 'Die Antwort des KI-Anbieters war unvollständig. Mit „Erneut versuchen“ sendest du den Brief noch einmal. Dabei können erneut Kosten entstehen.'
    case 'file_too_large':
      return `Die PDF-Datei ist für die Auswertung zu groß (höchstens ${maxPdfBytes / (1024 * 1024)} MB). PostFuchs schickt sie deshalb nicht an die KI.${earlier} Text und Seiten kannst du trotzdem ansehen und durchsuchen. Trag die Angaben von Hand ein und leg den Brief mit „Ohne Analyse ablegen“ ab.`
    case 'file_protected':
      return `Dieses PDF ist digital unterschrieben oder gegen Änderungen geschützt. PostFuchs schickt es deshalb nicht an die KI.${earlier} Text und Seiten kannst du trotzdem ansehen und durchsuchen. Trag die Angaben von Hand ein und leg den Brief mit „Ohne Analyse ablegen“ ab.`
    case 'file_integrity':
      return 'PostFuchs konnte die durchsuchbare PDF-Datei nicht dem Brief zuordnen. Lass den Betreiber die Texterkennung erneut ausführen und versuche dann die Auswertung erneut.'
    case 'file_invalid':
    case 'file_missing':
    case 'file_path_rejected':
      return 'Die PDF-Datei konnte für die Auswertung nicht gelesen werden.'
    default:
      return 'Die Auswertung ist fehlgeschlagen.'
  }
}

// A click that released the letter stays valid when it did not arrive.
function retryUndelivered(automatic: boolean) {
  return automatic
    ? 'PostFuchs versucht es später von selbst erneut.'
    : 'Hast du die Analyse per Klick gestartet, versucht PostFuchs es später von selbst erneut; sonst startest du sie mit „Erneut versuchen“.'
}

function retryLater(automatic: boolean) {
  return automatic
    ? 'PostFuchs versucht es später erneut.'
    : 'Starte die Analyse später mit „Erneut versuchen“.'
}

// Codes whose text is the same as another's. The page gets only the code
// it shows, so a code never tells more than the sentence did (e.g. a
// rejected file path looks like any unreadable file).
const sameText: Partial<Record<AnalysisErrorCode, AnalysisErrorCode>> = {
  timeout: 'network',
  file_missing: 'file_invalid',
  file_path_rejected: 'file_invalid',
  aborted: 'unknown',
}

/** The code the page may see for a failed analysis. */
export function shownAnalysisErrorCode(code: AnalysisErrorCode | null) {
  return code === null ? 'unknown' : (sameText[code] ?? code)
}
