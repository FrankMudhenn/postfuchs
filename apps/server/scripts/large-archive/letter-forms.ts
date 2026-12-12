import type { Extraction } from '../../src/analysis/extraction-schema.js'

type Task = NonNullable<Extraction['tasks']>[number]
type Variant = [subject: string, firstLine: string, ...moreLines: string[]]

function form(
  type: Extraction['document_type'],
  variants: [Variant, Variant, Variant, Variant],
  details?: {
    amount?: 'credit' | 'debit' | 'rate'
    task?: { kind: Task['kind']; title: string; days: number }
  },
) {
  return { type, variants, ...details }
}

export type LetterForm = ReturnType<typeof form>

export function subjectOf(form: LetterForm, variant: number, topic: string) {
  const [subject, ...lines] = form.variants[variant % form.variants.length]!
  const expand = (text: string) => text.replaceAll('{Thema}', topic)
  return { subject: expand(subject), lines: lines.map(expand), type: form.type }
}

export const forms = {
  utilityBill: form('rechnung', [
    [
      'Jahresabrechnung {Thema}',
      'Wir haben Ihren Verbrauch für {Thema} in den vergangenen zwölf Monaten abgerechnet.',
      'Die gezahlten Abschläge sind berücksichtigt.',
    ],
    [
      '{Thema}: Abrechnung für das Lieferjahr',
      'Aus der Ablesung zum Ende des Lieferjahres ergibt sich die unten genannte Nachzahlung.',
    ],
    [
      'Jahresrechnung für {Thema}',
      'Wir haben Ihre Abschläge mit den tatsächlichen Verbrauchskosten verrechnet.',
      'Der Anfangsstand entspricht dem Endstand der letzten Abrechnung.',
    ],
    [
      'Verbrauchsabrechnung {Thema}',
      'Der Verbrauch lag über der Prognose, auf der Ihre Abschläge beruhten.',
      'Der Saldo wird mit dieser Rechnung fällig.',
    ],
  ]),
  utilityCredit: form(
    'rechnung',
    [
      [
        'Jahresabrechnung {Thema} mit Guthaben',
        'Ihre Abschläge übersteigen die Kosten des vergangenen Lieferjahres.',
      ],
      [
        '{Thema}: Guthaben aus der Jahresrechnung',
        'Nach Abzug der Verbrauchskosten erstatten wir den unten angegebenen Betrag.',
      ],
      [
        'Verbrauchsabrechnung {Thema} und Erstattung',
        'Der erfasste Verbrauch ist gegenüber dem Vorjahr gesunken.',
        'Das Guthaben überweisen wir auf das vereinbarte Konto.',
      ],
      [
        'Auszahlung nach der Abrechnung für {Thema}',
        'Wir zahlen den Überschuss aus den bisherigen Abschlägen gesondert aus.',
      ],
    ],
    { amount: 'credit' },
  ),
  utilityRate: form(
    'info',
    [
      [
        'Neuer Abschlag für {Thema}',
        'Nach der Ablesung haben wir Ihren monatlichen Abschlag neu berechnet.',
      ],
      [
        '{Thema}: Änderung des Abschlags',
        'Die nächste Rate richtet sich nach dem Verbrauch der letzten Abrechnungsperiode.',
      ],
      [
        'Angepasste monatliche Rate für {Thema}',
        'Ab dem kommenden Monat ziehen wir den hier genannten Abschlag ein.',
        'Der vereinbarte Abbuchungstag bleibt bestehen.',
      ],
      [
        'Abschlagsplan für {Thema}',
        'Die verbleibenden Abschläge verteilen wir auf die Monate bis zur nächsten Abrechnung.',
      ],
    ],
    { amount: 'rate' },
  ),
  utilityPrice: form('info', [
    [
      'Preisanpassung für {Thema}',
      'Zum nächsten Abrechnungszeitraum ändert sich der Arbeitspreis.',
      'Der Grundpreis bleibt gleich.',
    ],
    [
      'Neues Preisblatt für {Thema}',
      'Der Grundpreis wird zum Quartalswechsel an die neuen Netzentgelte angepasst.',
    ],
    [
      'Änderung der Verbrauchspreise für {Thema}',
      'Die gesunkenen Beschaffungskosten geben wir mit dem nächsten Preisblatt weiter.',
    ],
    [
      'Tarifmitteilung zu Ihrer Versorgung mit {Thema}',
      'Für den kommenden Lieferzeitraum gelten die angekündigten neuen Tarifbedingungen.',
      'Ihre Abschläge prüfen wir mit der nächsten Abrechnung.',
    ],
  ]),
  utilityRenewal: form('info', [
    [
      'Vertragsverlängerung für {Thema}',
      'Ihr Liefervertrag läuft nach Ende der Mindestlaufzeit weiter.',
    ],
    [
      'Fortsetzung der Versorgung mit {Thema}',
      'Der bisherige Tarif wird für den nächsten Lieferzeitraum fortgeführt.',
    ],
    [
      'Bestätigung der Laufzeit für {Thema}',
      'Die Preisbindung wurde für ein weiteres Lieferjahr verlängert.',
    ],
    [
      'Information zur Verlängerung Ihres Vertrags für {Thema}',
      'Zum Ende der vereinbarten Laufzeit geht der Vertrag in die laufende Belieferung über.',
      'Ihre Kundennummer und der Abbuchungstag bleiben bestehen.',
    ],
  ]),
  meterReading: form(
    'info',
    [
      [
        'Erinnerung an den Zählerstand für {Thema}',
        'Uns fehlt der Zählerstand zum aktuellen Ablesetermin.',
      ],
      [
        '{Thema}: Ablesewert melden',
        'Bitte lesen Sie die Ziffern vor dem Komma ab und teilen Sie uns den Wert mit.',
      ],
      [
        'Rückfrage zum Zählerstand für {Thema}',
        'Für die kommende Abrechnung benötigen wir noch Ihre Ablesung.',
        'Geben Sie bei der Meldung auch das Ablesedatum an.',
      ],
      [
        'Letzter Aufruf zur Zählerablesung für {Thema}',
        'Ohne Ihre Rückmeldung müssen wir den Verbrauch für diese Abrechnung schätzen.',
      ],
    ],
    { task: { kind: 'einreichen', title: 'Zählerstand melden', days: 14 } },
  ),
  internetBill: form('rechnung', [
    [
      'Monatsrechnung Internet',
      'Die Rechnung enthält die Grundgebühr für Ihren Anschluss.',
    ],
    [
      'Rechnung für den Breitbandanschluss',
      'Für den letzten Monat berechnen wir Tarif und gemieteten Router getrennt.',
    ],
    [
      'Internetrechnung mit Anschlussgebühr',
      'Die einmalige Schaltung ist in dieser Rechnung enthalten.',
      'Der monatliche Tarif gilt ab der nächsten vollen Abrechnungsperiode.',
    ],
    [
      'Abrechnung Internet und Zusatzoptionen',
      'Zum Basistarif kommen in diesem Monat die nachgebuchten Optionen hinzu.',
    ],
  ]),
  internetDebit: form(
    'rechnung',
    [
      [
        'Monatsrechnung Internet per Lastschrift',
        'Wir buchen die Gebühr für den vergangenen Monat vom vereinbarten Konto ab.',
      ],
      [
        'Abbuchungsmitteilung zum Breitbandtarif',
        'Der Rechnungsbetrag wird beim nächsten Einzug berücksichtigt.',
      ],
      [
        'Internetrechnung mit Gutschrift auf die Grundgebühr',
        'Die Monatsgebühr ist nach Verrechnung Ihrer Tarifgutschrift niedriger.',
      ],
      [
        'Rechnung zum Anschluss und Router',
        'Die Miete für den Router ist in der Abbuchung enthalten.',
        'Ihre hinterlegte Bankverbindung gilt weiterhin.',
      ],
    ],
    { amount: 'debit' },
  ),
  internetUpdate: form('info', [
    [
      'Wartungsfenster für Ihren Internetanschluss',
      'Bei der Umstellung kann Ihre Verbindung nachts kurz unterbrochen werden.',
    ],
    [
      'Bestätigung der neuen Bandbreite',
      'Das neue Anschlussprofil ist an Ihrer Adresse freigeschaltet.',
    ],
    [
      'Hinweis zum Ende der Mindestlaufzeit',
      'Ihr Tarif kann nach dem Ende der Mindestlaufzeit monatlich gekündigt werden.',
    ],
    [
      'Änderung beim Routertausch',
      'Für die laufende Gerätegeneration stellen wir ab dem nächsten Monat Ersatz bereit.',
    ],
  ]),
  insuranceBill: form('rechnung', [
    [
      'Beitragsrechnung Hausrat',
      'Der neue Beitrag für die versicherten Räume wird zum angegebenen Termin fällig.',
    ],
    [
      'Rechnung zur Hausratversicherung',
      'Wir berechnen den Beitrag für das nächste Versicherungsquartal.',
    ],
    [
      'Hausratversicherung: fälliger Folgebeitrag',
      'Die Prämie für den vereinbarten Folgezeitraum ist jetzt zu zahlen.',
      'Der Schutz aus dem letzten Nachtrag bleibt bestehen.',
    ],
    [
      'Beitragsabrechnung für Ihre Hausratpolice',
      'Der zuletzt bestätigte Rabatt wurde im fälligen Beitrag berücksichtigt.',
    ],
  ]),
  insuranceRate: form('info', [
    [
      'Beitragsanpassung der Hausratversicherung',
      'Der Folgebeitrag ändert sich wegen gestiegener Wiederbeschaffungskosten.',
    ],
    [
      'Beitragsanpassung für das nächste Versicherungsjahr',
      'Mit Beginn des nächsten Versicherungsjahres gilt die neue Tarifstufe.',
    ],
    [
      'Mitteilung zur Beitragsanpassung',
      'Nach der turnusmäßigen Prüfung passen wir den Versicherungsbeitrag an.',
    ],
    [
      'Beitragsanpassung nach Tarifwechsel',
      'Die neu vereinbarte Selbstbeteiligung wirkt sich erst ab dem kommenden Quartal auf den Beitrag aus.',
      'Die aktuelle Abrechnung bleibt bestehen.',
    ],
  ]),
  insuranceEndorsement: form('info', [
    [
      'Nachtrag zur Hausratversicherung',
      'Wir haben die zusätzlich gemeldete Wohnfläche in den Vertrag aufgenommen.',
    ],
    [
      'Vertragsnachtrag zur Versicherungssumme',
      'Die Versicherungssumme wurde an Ihre aktualisierte Aufstellung angepasst.',
    ],
    [
      'Nachtrag nach Ihrem Wohnungswechsel',
      'Die neue Anschrift ist ab dem mitgeteilten Umzugstag versichert.',
      'Für die bisherige Wohnung gilt die vereinbarte Übergangszeit.',
    ],
    [
      'Nachtrag zur vereinbarten Selbstbeteiligung',
      'Bei künftigen Schäden wenden wir die im Gespräch bestätigte Selbstbeteiligung an.',
    ],
  ]),
  insuranceClaim: form('info', [
    [
      'Bestätigung Ihrer Schadenmeldung',
      'Wir haben die Meldung zum Wasserschaden aufgenommen.',
    ],
    [
      'Eingangsbestätigung zum Leitungswasserschaden',
      'Die von Ihnen übermittelten Fotos sind dem Schaden zugeordnet.',
    ],
    [
      'Schadenmeldung zum Hausrat erfasst',
      'Die Prüfung der beschädigten Gegenstände hat begonnen.',
    ],
    [
      'Bestätigung zur Prüfung des Schadensfalls',
      'Die Meldung ist bei uns eingegangen und wird unter Ihrer Vertragsnummer bearbeitet.',
      'Sobald die Prüfung abgeschlossen ist, melden wir uns.',
    ],
  ]),
  insuranceEvidence: form(
    'info',
    [
      [
        'Unterlagen zu Ihrer Schadenmeldung',
        'Für die Prüfung fehlt noch der Kaufbeleg des beschädigten Gegenstands.',
      ],
      [
        'Rückfrage zur Reparatur nach dem Schaden',
        'Bitte senden Sie uns den Kostenvoranschlag der Werkstatt.',
      ],
      [
        'Nachweis zur Hausratmeldung erbeten',
        'Wir benötigen eine Aufstellung der beschädigten Gegenstände mit dem jeweiligen Kaufjahr.',
      ],
      [
        'Offene Angaben für die Schadenprüfung',
        'Bitte reichen Sie die Fotos vom beschädigten Hausrat nach.',
      ],
    ],
    {
      task: {
        kind: 'einreichen',
        title: 'Unterlagen zum Schaden einreichen',
        days: 21,
      },
    },
  ),
  healthNotice: form('bescheid', [
    [
      'Bescheid zur Familienversicherung',
      'Wir bestätigen mit diesem Bescheid die Familienversicherung für den kommenden Zeitraum.',
    ],
    [
      'Bescheid über die Weiterversicherung',
      'Die Prüfung Ihrer Unterlagen hat die Fortsetzung der Familienversicherung ergeben.',
    ],
    [
      'Bescheid zur Erstattung von Behandlungskosten',
      'Die eingereichten Belege wurden geprüft und der anerkannte Betrag wird ausgezahlt.',
    ],
    [
      'Bescheid über die Befreiung von Zuzahlungen',
      'Die anrechenbaren Zuzahlungen haben Ihre persönliche Belastungsgrenze erreicht.',
      'Unsere Bestätigung gilt bis zum Ende des laufenden Kalenderjahres.',
    ],
  ]),
  healthEvidence: form(
    'info',
    [
      [
        'Einkommensnachweis für die Familienversicherung',
        'Für die jährliche Prüfung fehlt uns noch der aktuelle Nachweis über Ihr Einkommen.',
      ],
      [
        'Rückfrage zur Fortsetzung der Familienversicherung',
        'Bitte reichen Sie eine aktuelle Bestätigung über Ihre Beschäftigung ein.',
      ],
      [
        'Unterlagen zur Prüfung Ihrer Mitgliedschaft',
        'Wir benötigen noch die Bescheinigung zum letzten Beschäftigungszeitraum.',
      ],
      [
        'Beleg zu Ihrer Kostenerstattung',
        'Für die abschließende Prüfung brauchen wir eine lesbare Kopie der Rechnung.',
        'Bitte geben Sie Ihre Mitgliedsnummer an.',
      ],
    ],
    {
      task: {
        kind: 'einreichen',
        title: 'Nachweis an die Krankenkasse senden',
        days: 21,
      },
    },
  ),
  taxBill: form('bescheid', [
    [
      'Einkommensteuerbescheid mit Nachzahlung',
      'Der Bescheid für das Vorjahr berücksichtigt die bereits geleisteten Vorauszahlungen.',
    ],
    [
      'Bescheid zur Festsetzung der Einkommensteuer',
      'Nach der Verrechnung mit der einbehaltenen Lohnsteuer ist noch ein Betrag zu zahlen.',
    ],
    [
      'Geänderter Einkommensteuerbescheid',
      'Die nachgereichten Angaben sind in die Festsetzung eingeflossen.',
      'Dieser Bescheid ersetzt die Fassung vom Beginn des Jahres.',
    ],
    [
      'Bescheid über die verbleibende Einkommensteuer',
      'Bei der Veranlagung ergab sich die unten aufgeführte Differenz.',
    ],
  ]),
  taxAdvance: form('bescheid', [
    [
      'Bescheid über Einkommensteuer-Vorauszahlungen',
      'Für das nächste Quartal setzen wir eine Vorauszahlung fest.',
    ],
    [
      'Anpassung der Vorauszahlung laut Bescheid',
      'Die neue Vorauszahlung richtet sich nach den zuletzt festgesetzten Einkünften.',
    ],
    [
      'Vorauszahlung zur Einkommensteuer',
      'Der Bescheid gilt ab dem nächsten Zahlungstermin.',
      'Frühere Vorauszahlungen wurden dabei berücksichtigt.',
    ],
    [
      'Bescheid mit neuem Vorauszahlungsbetrag',
      'Nach der Prüfung Ihres Antrags haben wir die nächste Vorauszahlung neu berechnet.',
    ],
  ]),
  taxNotice: form('bescheid', [
    [
      'Einkommensteuerbescheid ohne Nachzahlung',
      'Die Vorauszahlungen decken die festgesetzte Steuer laut Bescheid vollständig.',
    ],
    [
      'Bescheid nach Prüfung der Steuererklärung',
      'Die Angaben aus Ihrer Erklärung sind in die Festsetzung eingeflossen.',
      'Aus der Festsetzung ergibt sich keine weitere Zahlung.',
    ],
    [
      'Bescheid zur Feststellung des Verlustvortrags',
      'Den festgestellten Betrag berücksichtigen wir im nächsten Veranlagungszeitraum.',
    ],
    [
      'Bescheid zur Berichtigung der Festsetzung',
      'Wir haben einen Übertragungsfehler in der bisherigen Festsetzung korrigiert.',
      'Der Abschlusssaldo bleibt unverändert.',
    ],
  ]),
  taxEvidence: form(
    'info',
    [
      [
        'Rückfrage zur Steuererklärung mit Frist',
        'Wir benötigen noch die Belege zu den erklärten Fahrtkosten.',
      ],
      [
        'Fehlender Nachweis zur Einkommensteuer',
        'Bitte senden Sie uns die Bescheinigung zu den angegebenen Vorsorgeaufwendungen.',
      ],
      [
        'Ergänzende Angaben für die Veranlagung',
        'Die Erklärung enthält noch keine Aufstellung der geltend gemachten Arbeitsmittel.',
      ],
      [
        'Bitte um Belege vor Erlass des Bescheids',
        'Für die abschließende Bearbeitung fehlen die Unterlagen zum angegebenen Haushaltswechsel.',
      ],
    ],
    {
      task: { kind: 'einreichen', title: 'Steuerbelege nachreichen', days: 25 },
    },
  ),
  authorityBill: form('bescheid', [
    [
      'Gebührenbescheid Abfall',
      'Der Bescheid setzt die Gebühren für die Abfallbehälter in diesem Jahr fest.',
    ],
    [
      'Bescheid zur Abfallentsorgung',
      'Die Gebühr für die regelmäßige Leerung wird mit diesem Schreiben fällig.',
    ],
    [
      'Bescheid nach Wechsel der Abfallbehälter',
      'Die anteilige Gebühr für das neue Behältervolumen ist berücksichtigt.',
    ],
    [
      'Bescheid über die Restabfallgebühr',
      'Die Leerungen des vergangenen Zeitraums wurden anhand der erfassten Behälter abgerechnet.',
    ],
  ]),
  authorityNotice: form('bescheid', [
    [
      'Bescheid zum Gebührenkonto',
      'Wir haben die neue Haushaltsgröße übernommen und erheben mit diesem Bescheid keine zusätzliche Gebühr.',
    ],
    [
      'Bescheid zum Abfuhrgebiet',
      'Die Zuordnung Ihres Grundstücks zum Abfuhrgebiet wurde überprüft.',
    ],
    [
      'Änderungsbescheid zum Abfallbehälter',
      'Der beantragte Behältertausch ist für die nächste Tour vorgemerkt.',
      'Bis dahin verwenden Sie bitte den bisherigen Behälter.',
    ],
    [
      'Bescheid über die Befreiung von der Biotonne',
      'Die Befreiung gilt weiter, solange Sie die Voraussetzungen für die Eigenkompostierung erfüllen.',
    ],
  ]),
  authorityDeadline: form(
    'bescheid',
    [
      [
        'Bescheid mit Frist für einen Widerspruch',
        'Den Antrag auf Befreiung von der Abfallgebühr haben wir geprüft und abgelehnt.',
      ],
      [
        'Bescheid zur abgelehnten Gebührenkorrektur',
        'Für den beantragten Abzug fehlt die Grundlage in der Gebührensatzung.',
      ],
      [
        'Bescheid zur weiteren Behälternutzung',
        'Den Änderungsantrag konnten wir für den laufenden Zeitraum nicht berücksichtigen.',
      ],
      [
        'Bescheid über die Zuordnung zum Gebührenbezirk',
        'Ihre bisherige Zuordnung bleibt nach Prüfung der Unterlagen bestehen.',
        'Beachten Sie bei Einwänden die unten genannte Frist.',
      ],
    ],
    { task: { kind: 'frist', title: 'Frist für einen Widerspruch', days: 30 } },
  ),
  rentBill: form('rechnung', [
    [
      'Nebenkostenabrechnung',
      'Wir haben die Betriebs- und Heizkosten für das Vorjahr abgerechnet.',
      'Ihre Vorauszahlungen wurden angerechnet.',
    ],
    [
      'Nebenkostenabrechnung mit Nachzahlung',
      'Aus höheren Heizkosten ergibt sich der unten aufgeführte Saldo.',
    ],
    [
      'Korrigierte Nebenkostenabrechnung',
      'Wir haben die Ablesewerte für Ihre Wohnung berichtigt und die Kosten neu verteilt.',
    ],
    [
      'Nebenkostenabrechnung nach Wohnungswechsel',
      'In der Abrechnung steht nur der Anteil bis zur Übergabe der Wohnung.',
    ],
  ]),
  rentCredit: form(
    'info',
    [
      [
        'Nebenkostenabrechnung mit Guthaben',
        'Ihre Vorauszahlungen waren höher als die Betriebskosten.',
      ],
      [
        'Guthaben aus der Nebenkostenabrechnung',
        'Den Überschuss aus der Jahresabrechnung überweisen wir in den nächsten Tagen.',
      ],
      [
        'Nebenkostenabrechnung zur letzten Mietperiode',
        'Die zeitanteilige Abrechnung ergibt ein Guthaben.',
        'Die Belege liegen in unserer Geschäftsstelle aus.',
      ],
      [
        'Erstattung zur Nebenkostenabrechnung',
        'Nach Berichtigung des Umlageschlüssels erhöht sich Ihr Guthaben.',
      ],
    ],
    { amount: 'credit' },
  ),
  rentNotice: form('info', [
    [
      'Austausch der Rauchwarnmelder',
      'Die beauftragte Firma tauscht die Geräte im Hausflur aus.',
    ],
    [
      'Information zur Kellerreinigung',
      'Die gemeinschaftlich genutzten Kellerräume werden am Monatsende gereinigt.',
    ],
    [
      'Wartung der zentralen Heizungsanlage',
      'Während der Arbeiten kann die Warmwasserversorgung kurz ausfallen.',
    ],
    [
      'Neuer Ansprechpartner für das Haus',
      'Anfragen zum Gebäude übernimmt ab dem nächsten Monat die örtliche Hausverwaltung.',
    ],
  ]),
  doctorBill: form('rechnung', [
    [
      'Rechnung zur Sprechstunde',
      'Wir berechnen die Beratung und Untersuchung aus Ihrer letzten Sprechstunde.',
    ],
    [
      'Privatrechnung für die Nachkontrolle',
      'Die Leistungen aus dem Kontrolltermin sind einzeln aufgeführt.',
    ],
    [
      'Rechnung zur Laboruntersuchung',
      'Die Auswertung der entnommenen Probe ist in der Rechnung enthalten.',
    ],
    [
      'Abrechnung Ihrer Vorsorgeuntersuchung',
      'Den Beleg über die bei uns erbrachten Leistungen können Sie zur Erstattung einreichen.',
    ],
  ]),
  doctorNotice: form('info', [
    [
      'Ihre Laborwerte liegen vor',
      'Die Auswertung geht wie vereinbart auch an Ihre überweisende Praxis.',
    ],
    [
      'Mitteilung zum Befundbericht',
      'Den abschließenden Bericht finden Sie bei Ihren Behandlungsunterlagen.',
    ],
    [
      'Bestätigung Ihrer Überweisung',
      'Die Unterlagen wurden für die Weiterbehandlung an die Fachpraxis übergeben.',
    ],
    [
      'Information zur Rezeptabholung',
      'Das vereinbarte Rezept liegt am Empfang zur Abholung bereit.',
    ],
  ]),
  doctorAppointment: form(
    'info',
    [
      [
        'Kontrolltermin in der Praxis',
        'Beim Kontrolltermin besprechen wir die bisherigen Befunde.',
      ],
      [
        'Termin zur Befundbesprechung',
        'Bitte bringen Sie den Laborbericht zu Ihrem Termin mit.',
      ],
      [
        'Bestätigung des Vorsorgetermins',
        'Für die Vorsorge haben wir den unten genannten Termin für Sie vorgemerkt.',
      ],
      [
        'Einladung zur medizinischen Nachkontrolle',
        'Bei der Nachkontrolle prüfen wir den Verlauf seit Ihrer letzten Behandlung.',
        'Bringen Sie dazu bitte Ihren aktuellen Medikamentenplan mit.',
      ],
    ],
    { task: { kind: 'termin', title: 'Termin in der Arztpraxis', days: 12 } },
  ),
  dentistBill: form('rechnung', [
    [
      'Zahnarzt: Rechnung für die Zahnreinigung',
      'Die Rechnung umfasst die professionelle Reinigung und Politur.',
    ],
    [
      'Zahnarzt: Rechnung zum Zahnersatz',
      'Die Laborleistungen sind zusammen mit der Behandlung aufgeführt.',
    ],
    [
      'Zahnarzt: Abrechnung der Füllung',
      'Wir stellen den vereinbarten Eigenanteil für die Füllung in Rechnung.',
    ],
    [
      'Zahnarzt: Behandlungsrechnung nach der Kontrolle',
      'Die Untersuchung und die Aufnahme des betroffenen Zahns sind einzeln berechnet.',
    ],
  ]),
  dentistNotice: form('info', [
    [
      'Zahnarzt: Kopie Ihres Heil- und Kostenplans',
      'Wir übersenden Ihnen die bestätigte Fassung für Ihre Unterlagen.',
    ],
    [
      'Zahnarzt: Hinweise nach der Zahnbehandlung',
      'Die Informationen zur Pflege der behandelten Stelle finden Sie im beiliegenden Merkblatt.',
    ],
    [
      'Zahnarzt: Bestätigung der Kostenübernahme',
      'Die Rückmeldung Ihrer Versicherung liegt uns vor und wurde zum Behandlungsplan genommen.',
    ],
    [
      'Zahnarzt: Unterlagen zur Verlaufskontrolle',
      'Die Aufnahme vom letzten Besuch wurde in Ihre Behandlungsakte übernommen.',
    ],
  ]),
  dentistAppointment: form(
    'info',
    [
      [
        'Zahnarzt: Termin zur Kontrolle',
        'Wir haben einen Termin für die Untersuchung der behandelten Stelle vereinbart.',
      ],
      [
        'Zahnarzt: Erinnerung an die Vorsorge',
        'Für die nächste Vorsorge ist der unten genannte Termin reserviert.',
      ],
      [
        'Zahnarzt: Termin zur Anprobe',
        'Bitte kommen Sie zur Anprobe in die Praxis und bringen Sie Ihren bisherigen Zahnersatz mit.',
      ],
      [
        'Zahnarzt: Termin zur Zahnreinigung',
        'Wir halten den vereinbarten Termin für die Reinigung frei.',
        'Bringen Sie bei Änderungen bitte Ihren Medikamentenplan mit.',
      ],
    ],
    { task: { kind: 'termin', title: 'Termin beim Zahnarzt', days: 10 } },
  ),
  repairBill: form('rechnung', [
    [
      'Rechnung für die Heizungswartung',
      'Wir haben die Heizung gewartet und die Dichtung am Ventil erneuert.',
    ],
    [
      'Rechnung für den Ventiltausch',
      'Der Betrag enthält das neue Ventil und die Anfahrt zum zweiten Termin.',
    ],
    [
      'Rechnung zur Pumpenreparatur',
      'Die Arbeitszeit für den Einbau ist zusammen mit dem Ersatzteil aufgeführt.',
    ],
    [
      'Rechnung für die Prüfung des Heizkreises',
      'Wir haben die Leitungen nach dem Druckverlust untersucht.',
      'Die Kosten für den anschließenden Probelauf sind enthalten.',
    ],
  ]),
  repairNotice: form('info', [
    [
      'Wartungsbericht Heizung',
      'Der Probelauf nach der Wartung war unauffällig.',
    ],
    [
      'Bestätigung der Ersatzteilbestellung',
      'Das passende Bauteil wurde für Ihre Anlage bestellt.',
    ],
    [
      'Prüfprotokoll der Heizungsanlage',
      'Die gemessenen Werte liegen im angegebenen Betriebsbereich.',
    ],
    [
      'Hinweis zur Pflege des Heizkreises',
      'Für den nächsten Herbst empfehlen wir eine Kontrolle des Anlagendrucks.',
    ],
  ]),
  retailBill: form('rechnung', [
    [
      'Rechnung zur Bestellung',
      'Wir berechnen die ausgelieferten Haushaltswaren einschließlich Versand.',
    ],
    [
      'Rechnung für die Nachlieferung',
      'Die bisher fehlenden Artikel haben wir mit der zweiten Sendung abgerechnet.',
    ],
    [
      'Sammelrechnung zu Ihrer Warenlieferung',
      'Die in zwei Paketen versandten Artikel stehen auf derselben Rechnung.',
    ],
    [
      'Rechnung für Ihre Ersatzbestellung',
      'Nur die zusätzlich gewünschten Artikel sind in diesem Betrag enthalten.',
    ],
  ]),
  retailCredit: form(
    'info',
    [
      [
        'Bestätigung der Rücksendung',
        'Ihre Rücksendung ist vollständig bei uns angekommen.',
      ],
      [
        'Rückerstattung zur stornierten Bestellung',
        'Der bereits gezahlte Betrag geht auf das ursprüngliche Konto zurück.',
      ],
      [
        'Gutschrift für die zurückgesandte Ware',
        'Die geprüften Artikel wurden zum vereinbarten Preis gutgeschrieben.',
      ],
      [
        'Erstattung nach Teillieferung',
        'Den Wert der unverfügbaren Artikel erstatten wir gesondert.',
        'Die bereits zugestellte Ware ist davon unberührt.',
      ],
    ],
    { amount: 'credit' },
  ),
  retailNotice: form('info', [
    [
      'Versandbestätigung zu Ihrer Bestellung',
      'Die erste Teillieferung wurde an den Paketdienst übergeben.',
    ],
    [
      'Mitteilung zum Liefertermin',
      'Der letzte Artikel wird wegen eines Lieferengpasses später verschickt.',
    ],
    [
      'Bestätigung zum Austausch eines Artikels',
      'Wir haben den geprüften Ersatzartikel auf den Weg gebracht.',
    ],
    [
      'Lieferbeleg zu Ihren Haushaltswaren',
      'Die Aufstellung enthält ausschließlich die zugestellten Artikel.',
    ],
  ]),
  bankNotice: form('info', [
    [
      'Mitteilung zum Sparkonto',
      'Die Zinsen für das vergangene Jahr wurden auf Ihrem Sparkonto gutgeschrieben.',
    ],
    [
      'Kontoauszug zum Jahresabschluss',
      'Der Auszug enthält die Buchungen des letzten Quartals.',
    ],
    [
      'Information zur Änderung des Sparzinses',
      'Der variable Zinssatz wird mit Beginn des nächsten Monats angepasst.',
    ],
    [
      'Jahresbescheinigung zu Ihren Kapitalerträgen',
      'Die Bescheinigung enthält die Summe der seit Jahresbeginn gutgeschriebenen Erträge.',
    ],
  ]),
  bankEvidence: form(
    'info',
    [
      [
        'Rückfrage zu Ihrem Freistellungsauftrag',
        'Für den neuen Auftrag fehlt uns noch Ihre steuerliche Zuordnung.',
      ],
      [
        'Aktualisierung der Kontounterlagen',
        'Bitte bestätigen Sie die bei uns hinterlegte Postanschrift.',
      ],
      [
        'Unterschrift für Ihre Kontovollmacht',
        'Der eingereichte Vordruck ist noch nicht vollständig unterschrieben.',
      ],
      [
        'Hinweis zum fehlenden Nachweis für Ihr Konto',
        'Bitte schicken Sie uns die ergänzende Wohnsitzbescheinigung.',
      ],
    ],
    {
      task: { kind: 'einreichen', title: 'Kontounterlagen ergänzen', days: 28 },
    },
  ),
  clubBill: form('rechnung', [
    [
      'Jahresbeitrag zur Mitgliedschaft',
      'Der Jahresbeitrag für Ihre Familienmitgliedschaft ist fällig.',
    ],
    [
      'Beitragsrechnung für das kommende Vereinsjahr',
      'Die Rechnung enthält den beschlossenen Beitrag für aktive Mitglieder.',
    ],
    [
      'Rechnung zum anteiligen Vereinsbeitrag',
      'Nach Ihrem Eintritt berechnen wir nur die verbleibenden Monate.',
    ],
    [
      'Vereinsbeitrag und Kursgebühr',
      'Der gebuchte Kurs ist neben dem Mitgliedsbeitrag in dieser Rechnung aufgeführt.',
    ],
  ]),
  clubNotice: form('info', [
    [
      'Einladung zur Jahresversammlung',
      'Wir stellen das Programm für die kommende Saison vor.',
      'Die Tagesordnung hängt im Vereinsraum aus.',
    ],
    [
      'Mitteilung zum Sommerprogramm',
      'Die regelmäßigen Treffen finden in den Ferien an der Vereinshalle statt.',
    ],
    [
      'Protokoll der Mitgliederversammlung',
      'Die beschlossenen Termine und die Wahlergebnisse liegen für Sie bereit.',
    ],
    [
      'Information zur neuen Hallenbelegung',
      'Die Zeiten der Übungsgruppen ändern sich mit dem nächsten Trainingsplan.',
    ],
  ]),
  vehicleBill: form('bescheid', [
    [
      'Bescheid zur Kraftfahrzeugsteuer',
      'Wir setzen die Kraftfahrzeugsteuer für den kommenden Jahreszeitraum fest.',
    ],
    [
      'Kfz-Steuerbescheid nach Ummeldung',
      'Der Bescheid berücksichtigt den Beginn der Zulassung in diesem Jahr.',
    ],
    [
      'Bescheid über die geänderte Kfz-Steuer',
      'Die berichtigten Fahrzeugdaten führen zu einem neuen Steuerbetrag.',
    ],
    [
      'Kfz-Steuer: Bescheid für den Saisonzeitraum',
      'Die Festsetzung gilt für den im Zulassungsantrag genannten Saisonzeitraum.',
    ],
  ]),
  vehicleNotice: form('info', [
    [
      'Mitteilung zum Bescheid für die Kfz-Steuer',
      'Die jährliche Steuer wird wie gewohnt eingezogen.',
    ],
    [
      'Bestätigung des Mandats zur Kraftfahrzeugsteuer',
      'Wir verwenden die bestätigte Bankverbindung beim nächsten Einzug.',
    ],
    [
      'Mitteilung zum Zeitraum der Saisonsteuer',
      'Der mitgeteilte Wechsel gilt erst ab Beginn der nächsten Saison.',
    ],
    [
      'Hinweis zur Zuständigkeit nach der Ummeldung',
      'Ihre Unterlagen wurden an die für den neuen Wohnort zuständige Stelle weitergeleitet.',
    ],
  ]),
  privateNotice: form('info', [
    [
      'Persönliche Mitteilung',
      'Wie besprochen schicken wir Ihnen die Unterlagen im verschlossenen Umschlag.',
    ],
    [
      'Vertrauliche Unterlagen für Ihre Ablage',
      'Die erbetenen Kopien liegen Ihrem Schreiben bei.',
    ],
    [
      'Persönliche Aufstellung',
      'Die Ergebnisse unseres Gesprächs sind für Ihre eigenen Unterlagen zusammengefasst.',
    ],
    [
      'Vertrauliche Abschrift',
      'Wir übersenden die von Ihnen angeforderte Fassung zur persönlichen Verwendung.',
    ],
  ]),
  brochure: form('werbung', [
    [
      'Hinweis auf eine neue Broschüre',
      'Unsere neue Broschüre liegt ab sofort in der Geschäftsstelle aus.',
    ],
    [
      'Angebote zum Saisonbeginn',
      'In den kommenden Wochen stellen wir die neuen Leistungen vor.',
    ],
    [
      'Informationsblatt für Interessierte',
      'Die aktuelle Übersicht senden wir Ihnen zur Orientierung.',
    ],
    [
      'Einladung zum Tag der offenen Tür',
      'Am nächsten Aktionstag können Sie unsere Geschäftsstelle kennenlernen.',
      'Eine Anmeldung ist freiwillig.',
    ],
  ]),
  contract: form('vertrag', [
    [
      'Vertragsbestätigung: {Thema}',
      'Wir bestätigen den Abschluss zu den unten genannten Bedingungen.',
    ],
    [
      'Vertragsunterlagen für {Thema}',
      'Die vereinbarte Leistung steht ab dem angegebenen Vertragsbeginn zur Verfügung.',
    ],
    [
      'Bestätigung zum Vertrag für {Thema}',
      'Ihr Antrag wurde angenommen und die Laufzeit ist wie folgt festgehalten.',
    ],
    [
      'Vereinbarung für {Thema}',
      'Die Beiträge und Laufzeit entsprechen dem zuletzt besprochenen Angebot.',
      'Bewahren Sie diese Bestätigung bei Ihren Vertragsunterlagen auf.',
    ],
  ]),
  firstReminder: form('mahnung', [
    [
      'Erste Mahnung zur offenen Rechnung',
      'Zu der genannten Rechnung ist noch kein Zahlungseingang vermerkt.',
    ],
    [
      'Mahnung mit neuer Zahlungsfrist',
      'Nach dem ersten Fälligkeitstag haben wir den unten genannten Betrag als offen festgestellt.',
    ],
    [
      'Mahnung für den ausstehenden Betrag',
      'Bitte gleichen Sie die unten aufgeführte Forderung innerhalb der neuen Frist aus.',
    ],
    [
      'Mahnung und Bitte um Prüfung Ihrer Zahlung',
      'Unser Konto weist noch keinen Eingang zu der angegebenen Rechnungsnummer aus.',
      'Falls Sie bereits überwiesen haben, prüfen Sie bitte den Verwendungszweck.',
    ],
  ]),
  lastReminder: form('mahnung', [
    [
      'Letzte Mahnung',
      'Auf unsere erste Mahnung ist keine Zahlung eingegangen.',
    ],
    [
      'Letzte Mahnung vor Abgabe der Forderung',
      'Wenn diese Frist verstreicht, geben wir die Forderung zur weiteren Bearbeitung ab.',
    ],
    [
      'Abschließende Mahnung mit Nachfrist',
      'Wir gewähren letztmalig eine kurze Verlängerung der Zahlungsfrist.',
    ],
    [
      'Letzte Mahnung einschließlich Gebühren',
      'Die Forderung ist trotz der bisherigen Schreiben offen.',
      'Im Gesamtbetrag sind die zusätzlichen Mahnkosten enthalten.',
    ],
  ]),
  collection: form('mahnung', [
    [
      'Inkassoschreiben',
      'Wir wurden mit dem Einzug der unten genannten Forderung beauftragt.',
    ],
    [
      'Inkasso: Zahlungsaufforderung zur Hauptforderung',
      'Der ursprüngliche Gläubiger hat uns die Bearbeitung übergeben.',
    ],
    [
      'Inkasso: Aufforderung nach letzter Mahnung',
      'Der Gesamtbetrag enthält neben der Hauptforderung die aufgeführten Gebühren.',
    ],
    [
      'Inkassoauftrag zur offenen Rechnung',
      'Wir führen die Forderung unter der im Brief angegebenen Rechnungsnummer.',
      'Bitte richten Sie Rückfragen zu diesem Schreiben an unsere Geschäftsstelle.',
    ],
  ]),
}
