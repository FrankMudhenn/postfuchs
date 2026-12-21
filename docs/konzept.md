# Konzept

Stand: 2026-11-22

## Wozu PostFuchs da ist

PostFuchs liest eingescannte Briefpost, legt sie geordnet ab und zeigt, was zu tun ist. Die wichtigste Frage lautet **Was muss ich bezahlen, an wen, bis wann, und in welchem Brief steht das?**

Gedacht ist er für jemanden, der seine Briefe nicht liest und deshalb Mahnungen bekommt.

## Was nicht zum Projekt gehört

Der Scanner selbst ist nicht Teil von PostFuchs. Damit kein NAS dazwischen nötig ist, bringt PostFuchs einen eigenen Empfang mit, an den der Scanner per SFTP sendet (Anleitung in `docs/scanner-einrichten.md`). Daneben bleibt der Weg über einen Ordner, in dem die gescannten PDFs auftauchen.

## Weg eines Briefs

1. **Eingang.** PostFuchs beobachtet den Scan-Ordner. Sobald ein neues PDF fertig geschrieben ist, legt PostFuchs es unveränderlich im Archiv ab. Du kannst auch PDFs oder Fotos hochladen. Mehrere Fotos lassen sich zu einem Brief zusammenfassen. Doppelte Dateien erkennt PostFuchs an ihrer Prüfsumme.
2. **Texterkennung:** OCR läuft lokal mit `ocrmypdf`. Danach ist das PDF durchsuchbar, und der Text steht für die Volltextsuche bereit. Hat ein Brief mehr als 50 Seiten, startet die Texterkennung erst, wenn du am Brief „Trotzdem verarbeiten“ wählst.
3. **Analyse:** Sobald ein Brief für die Analyse freigegeben ist, geht seine geprüfte, durchsuchbare PDF-Fassung an den gewählten KI-Anbieter. Kann PostFuchs keine solche Fassung erstellen, bleibt der Brief vor Ort. Die Auswertung liefert einen strukturierten Datensatz mit diesen Angaben.
   - Absender, Datum, Dokumenttyp (Rechnung, Mahnung, Bescheid, Vertrag, Info, Werbung)
   - Kurzfassung und Schlagworte
   - Kunden-, Vertrags- und Aktenzeichen
   - bei Zahlungen: Betrag, Empfänger, IBAN, Verwendungszweck, Frist, Mahnstufe
4. **Zuordnung zu Vorgängen:** Eine Mahnung wird an die ursprüngliche Rechnung gehängt. Eine offene Forderung mit drei Briefen ist ein Vorgang, nicht drei offene Posten.
5. **Wissen:** Aus den Briefen entsteht eine Liste der Verträge und Versicherungen (Anbieter, Vertragsnummer, Beitrag, zugehörige Briefe).

## Was der Nutzer sieht

- Unter **„Zu erledigen“** kannst du offene Zahlungen nach Frist oder Briefdatum sortieren. Nur bei aufsteigender Frist stehen Mahnungen und überfällige Rechnungen zuerst. Wenn du eine Zahlung öffnest, siehst du den zugehörigen Brief in der Detailansicht neben den Zahlungsdaten, am Handy darunter. Du kannst Zahlungen als bezahlt markieren. Hast du mehrere Zahlungen an denselben Empfänger mit einer Überweisung beglichen, kannst du diese als Sammelzahlung eintragen.
- Den **GiroCode** zeigt PostFuchs bei geeigneten Zahlungen in Euro an. Diesen QR-Code liest deine Banking-App ein. Dazu braucht PostFuchs unter anderem eine gültige IBAN und einen Empfängernamen.
- Bei der **IBAN-Prüfung** kontrolliert PostFuchs die Prüfziffer gelesener IBANs und kennzeichnet ungültige Angaben. Den gelesenen Wert kannst du mit dem Brief vergleichen.
- **Aufgaben:** Was ein Brief außer einer Zahlung verlangt (Termin, Widerspruchsfrist, etwas einreichen oder entscheiden), erkennt die Analyse und stellt es sofort unter „Zu erledigen“, gekennzeichnet als „von PostFuchs erkannt“, unsichere Fristen markiert. Aufgaben lassen sich abhaken, als „nicht nötig“ markieren, von Hand anlegen und ändern; eine Neuanalyse ändert nichts, was du gesetzt hast. Die Wiedervorlage einer Notiz ist eine solche Aufgabe.
- **Verlauf und Wiedervorlage:** Zu jedem Brief lassen sich Notizen, Telefonate, E-Mails und geschriebene Briefe festhalten (der Vorgang zeigt sie aus allen seinen Briefen), mit einem Tag zur Wiedervorlage, an dem sie unter „Zu erledigen“ erscheinen. Notizen gehen nie an die KI.
- **Zurückstellen:** Wenn du eine Zahlung später erledigen willst, wählst du einen Tag und kannst einen Grund dazuschreiben. Bis dahin steht sie unter „Zurückgestellt“. Bei einem neuen Brief im Vorgang oder wenn die Frist näher rückt, kann sie früher in die Hauptliste zurückkommen.
- **Ablage:** alle Briefe mit Suche und Filter nach Absender, Typ, Schlagwort und Jahr.
- **Fragen an deine Briefe:** Du stellst eine Frage in eigenen Worten. Der KI-Anbieter schlägt zuerst nur aus deiner Frage Suchwörter, einen Absender und einen Zeitraum vor. PostFuchs sucht damit selbst in den Briefen und schickt nur passende Ausschnitte an den KI-Anbieter. Die Antwort nennt die Briefe, aus denen sie stammt. Fragst du nach einer Summe („Wie viel habe ich 2026 an die Stadtwerke bezahlt?“), rechnet PostFuchs selbst aus den gespeicherten Zahlungen und zeigt Summe und Zahlungen; die KI sieht davon nichts. Passende private Briefe zeigt PostFuchs dir in einer eigenen Liste, sie gehen nicht an die KI. Jedes Konto hat einen eigenen Verlauf seiner Fragen, den es einzeln oder ganz löschen kann.
- **Papierkorb:** Gelöschte Briefe liegen 30 Tage im Papierkorb und lassen sich wiederherstellen oder endgültig löschen.
- **Verträge und Versicherungen:** die Übersicht, wo man was hat.
- **Altbestand:** Du kannst alte Unterlagen nachscannen. PostFuchs wertet sie aus und legt sie ab. Ihre Zahlungen gelten als erledigt. Bei Bedarf kannst du eine Zahlung von Hand öffnen.

PostFuchs überweist nie selbst und hat keinen Zugriff auf Bankkonten.

## Nutzer und Betrieb

- **Eine Instanz ist ein Haushalt** mit einer gemeinsamen Ablage. Es gibt einen Login mit mehreren Konten, aber keine Datentrennung zwischen den Konten.
- **Nicht mandantenfähig.** Ein weiterer, unabhängiger Nutzer bekommt eine eigene Instanz.
- Der Betrieb ist auf das **Heimnetz** beschränkt. Dort kannst du die Weboberfläche über einen Vorschalt-Dienst mit HTTPS öffnen. Eine direkte Freigabe ins Internet ist auch mit diesem Dienst ausgeschlossen. Für späteren Zugriff von unterwegs ist ein VPN vorgesehen. [Anleitung zum Betrieb hinter einem Vorschalt-Dienst](betrieb-hinter-proxy.md)
- **Am Handy** wird die Weboberfläche als PWA genutzt (passt sich an und lässt sich auf dem Startbildschirm ablegen). Es gibt keine eigene App.
- **Betrieb** als Docker-Container auf einem Server im Heimnetz.

## Datenschutz

Die Briefe gehen zur Analyse an einen KI-Anbieter in der Cloud. Das ist bewusst so entschieden, weil lokale Modelle bei Beträgen, IBANs und Fristen deutlich schwächer sind. Der Haushalt wählt unter „Einstellungen“ → „KI-Anbieter“ zwischen Anthropic (Claude, Voreinstellung) und OpenAI (ChatGPT). Es geht immer nur an den gewählten Anbieter; fällt er aus, schickt PostFuchs den Brief nicht ersatzweise an den anderen. Ein Wechsel gilt für alle Briefe, die noch nicht ausgewertet sind; schon ausgewertete Briefe werden nicht neu ausgewertet. Je Analyse wird gespeichert, welcher Anbieter und welches Modell sie gemacht haben.

### Anthropic (Claude)

- API-Daten werden von Anthropic standardmäßig nicht zum Training verwendet.
- **Aufbewahrung bei Anthropic:** Anfragen und Antworten der API werden automatisch innerhalb von 30 Tagen nach Eingang bzw. Erzeugung gelöscht. Ausnahmen: Stufen die automatischen Prüfsysteme eine Anfrage als Verstoß gegen die Nutzungsrichtlinie ein, werden Anfrage und Antwort bis zu 2 Jahre und die Prüfbewertungen bis zu 7 Jahre aufbewahrt; außerdem länger, wenn das Gesetz es verlangt. PostFuchs nutzt keine Dienste mit längerer Speicherung (etwa die Files API); das PDF wird bei jeder Analyse direkt mitgeschickt. Quelle: Anthropic Privacy Center, „How long do you store my organization's data?“ (https://privacy.claude.com/en/articles/7996866-how-long-do-you-store-my-organization-s-data), Stand der Seite 2026-07-01, nachgelesen am 2026-11-21.
- **Ersatzmodell bei Ablehnung:** Lehnen die Sicherheitsfilter von Claude Opus 5.5 einen Brief ab, rechnet Anthropic dieselbe Anfrage mit einem anderen Anthropic-Modell (Ersatzmodell) nach. Der Brief verlässt dabei Anthropic nicht.
### OpenAI (ChatGPT)

- **Training:** Daten, die über die OpenAI-API geschickt werden, nutzt OpenAI seit dem 1. März 2023 nicht zum Training, außer man stimmt ausdrücklich zu.
- **Aufbewahrung bei OpenAI:** Für die Missbrauchsprüfung bewahrt OpenAI Anfragen und Antworten der API bis zu 30 Tage auf; länger nur, wenn das Gesetz es verlangt oder es zum Schutz der Dienste oder Dritter vor Schaden nötig ist. Hochgeladene Dateien (also auch das PDF) werden beim Eingang automatisch auf Darstellungen sexuellen Kindesmissbrauchs geprüft; was dabei auffällt, wird für eine Prüfung durch Menschen aufbewahrt. Zusätzlich speichert die Responses-API Antworten standardmäßig 30 Tage als „Anwendungszustand“; PostFuchs schaltet das mit `store: false` ab. PostFuchs nutzt weder die Files-API noch gespeicherte Unterhaltungen; das PDF geht bei jeder Analyse direkt mit, unter dem festen Namen `brief.pdf` statt des Dateinamens vom Scanner.
- Quellen: OpenAI, „Data controls in the OpenAI platform“ (https://developers.openai.com/api/docs/guides/your-data, ohne Datumsangabe), und „Enterprise privacy at OpenAI“ (https://openai.com/enterprise-privacy/, Stand der Seite 2026-01-08), beide nachgelesen am 2026-11-22.

### Für beide Anbieter

- PostFuchs nutzt einen eigenen API-Schlüssel, der für nichts anderes verwendet wird. Der Schlüssel wird in der Oberfläche eingetragen und liegt verschlüsselt in der Datenbank; er wird nie wieder angezeigt (nur die letzten vier Zeichen) und steht in keinem Log.
- Briefinhalte stehen nie in Logs.
- **Ordner „privat":** Ein zweiter Scan-Ordner. Briefe von dort werden archiviert und durchsuchbar gemacht, aber nie an die KI geschickt und verlassen das Heimnetz nie. Für einen bereits eingelesenen Brief nutze „Doch privat“. Eine unveränderte Kopie der Originaldatei im privaten Eingang macht den vorhandenen Brief ebenfalls privat. Ein neuer Scan oder eine ausgegebene PDF mit verändertem Dateiinhalt ergibt einen eigenen Brief. Dann bleibt der ursprüngliche Brief unverändert. Der Nutzer verschlagwortet private Briefe von Hand. Die Sicherung auf das eigene NAS enthält sie, unverschlüsselt; das NAS steht im Heimnetz.
- **Fragen an deine Briefe: Ausschnitte aus bereits ausgewerteten Briefen.** Zu einer Frage gehen nur Ausschnitte von Briefen mit, die der gerade gewählte Anbieter schon ausgewertet hat: höchstens 8 Briefe mit Absender, Datum, Betreff, Zusammenfassung und bis zu 1500 Zeichen erkanntem Text, zusammen höchstens 12000 Zeichen. So bekommt der Anbieter nichts, was er nicht schon hatte. Als Absender und Datum geht nur mit, was die Analyse aus diesem Brief gelesen hat, nicht der Name aus dem Absender-Verzeichnis und kein Datum, das du selbst gesetzt hast. Nie dabei sind private Briefe, Briefe im Papierkorb, Briefe, die nur der andere Anbieter gesehen hat, Notizen und eine von dir selbst geschriebene Zusammenfassung. Nach der Suche prüft PostFuchs die ausgewählten Briefe noch einmal, bevor es die Anfrage abschickt. Ist die Analyse angehalten, schickt PostFuchs auch keine Fragen. Je Konto gehen höchstens 10 Fragen pro Minute, im ganzen Haushalt höchstens 60 pro Stunde.
- **Fragen: der erste Schritt bekommt nur die Frage.** Vor der Suche geht deine Frage zusammen mit dem heutigen Datum und festen Listen von PostFuchs (welche Arten von Fragen es gibt) an den Anbieter. Nichts aus deinen Briefen geht dabei mit: keine Absender, keine Titel, keine Zahlen. Deine Frage geht also bei jeder Frage an den Anbieter, auch wenn PostFuchs danach nichts Passendes findet. Der Anbieter schlägt nur Suchwörter, einen Absender, einen Zeitraum und die Art der Frage vor. PostFuchs traut dem Vorschlag nicht: Es nimmt nur einfache Wörter und echte Kalendertage, vergleicht den Absender nur bei sich selbst und sucht immer auch mit den Wörtern deiner Frage. Geht der erste Schritt schief, sucht PostFuchs nur mit den Wörtern deiner Frage. Es gibt keine Rückfragen und keinen Gesprächsverlauf beim Anbieter: Jede Frage steht für sich.
- **Summen rechnet PostFuchs, nicht die KI.** Bei einer Frage nach einer Summe geht nach dem ersten Schritt nichts mehr an den Anbieter. Eine Summe rechnet nie breiter als gefragt: Nennt die Frage einen Absender, zählen nur seine Zahlungen; nennt sie etwas anderes („Strom“), nur Zahlungen aus Briefen, in denen das vorkommt; alle Zahlungen eines Zeitraums nur, wenn die Frage weder Absender noch Inhalt nennt. Kann PostFuchs einen genannten Absender oder Zeitraum nicht zuordnen, rechnet es nicht und bittet um eine genauere Frage. Bezahlt und offen stehen getrennt, nie zusammengezählt. Überweisungen ohne Brief zählt PostFuchs nicht mit, es sagt nur, wie viele es gibt. Zahlungen privater Briefe und von Briefen im Papierkorb sind nie dabei; PostFuchs sagt nur, wie viele private Zahlungen weggelassen wurden.
- **Private Briefe nur bei dir.** Passen private Briefe zur Suche, zeigt PostFuchs sie dir getrennt an. Über sie geht nichts an den Anbieter, auch keine Anzahl.
- **Verlauf nur bei dir.** Frage und Antwort (oder Summe) speichert PostFuchs im Verlauf deines Kontos, höchstens 200 Einträge; die ältesten fallen heraus. Andere Konten sehen deinen Verlauf nicht. Der Verlauf geht nie an einen Anbieter und steht in keinem Log. Wird ein Brief endgültig gelöscht oder nachträglich privat, löscht PostFuchs jeden Eintrag, der ihn nennt, weil die Antwort seinen Inhalt wiedergeben kann. Liegt ein Brief im Papierkorb, bleibt der Eintrag mit seinem Antworttext stehen, nennt den Brief aber nicht mehr (kein Link, kein Titel); erst das endgültige Löschen entfernt den Eintrag. Wird ein Brief privat, gelöscht oder das Konto entfernt, während die Frage noch läuft, kommt die Antwort ohne diesen Brief an und wird nicht gespeichert. Wird ein Konto gelöscht, verschwindet sein Verlauf. Der Verlauf liegt in der Datenbank und ist deshalb auch in der Sicherung.
- **Kosten der Fragen:** Gespeichert werden je Anfrage an den Anbieter Anbieter, Modell, verbrauchte Tokens und Zeitpunkt; eine Frage macht höchstens zwei Anfragen.
- **Analyse steuern.** Unter „Einstellungen“ → „KI“ kannst du eine Wartezeit einstellen oder die automatische Analyse ausschalten. Die Texterkennung läuft weiter. Die Analyse startest du bei Bedarf am Brief oder für mehrere Briefe in der Ablage. Bei „Neu analysieren“ zeigt PostFuchs den gewählten Anbieter. Hat sich die Auswahl inzwischen geändert oder lässt sie sich nicht prüfen, lade sie neu und bestätige noch einmal. Wechselt jemand nach deiner Freigabe den Anbieter, geht der Brief an den beim Versand gewählten Anbieter. Du kannst die Wartezeit auch bei ausgeschalteter Automatik speichern. Sie zählt ab Eingang des Briefs. Bei den voreingestellten 0 Minuten bleibt nach der Texterkennung keine Zeit für „Doch privat“. Warten Briefe auf die automatische Analyse, zeigt PostFuchs vor dem Einschalten, wie viele sofort oder später fällig sind, und fragt nach deiner Bestätigung. „Doch privat“ stoppt weitere Sendungen für einen normal eingegangenen Brief dauerhaft. Was schon bei der KI angekommen ist, lässt sich nicht zurückholen. Ein Klick, der einen Brief zur Analyse schickt, gilt nur für den Stand, den die Seite beim Klick gezeigt hat: Hast du den Brief inzwischen in den Papierkorb gelegt und wiederhergestellt, auf „privat“ gesetzt oder ohne Analyse abgelegt, auch in einem anderen Tab, schickt PostFuchs ihn nicht los und meldet, dass der Brief inzwischen geändert wurde.
