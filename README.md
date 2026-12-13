<p align="center">
  <img src="assets/branding/readme-banner.png" alt="PostFuchs: ein Fuchs mit Brille sortiert Briefe in einen Ablagekasten" width="760">
</p>

**Deutsch** · [English](README.en.md)

# PostFuchs

PostFuchs liest deine gescannten Briefe, legt sie mit Schlagworten ab und zeigt dir, was du bezahlen musst, an wen und bis wann. Den passenden Brief siehst du gleich daneben.

[Mit Docker installieren](https://github.com/FrankMudhenn/postfuchs/wiki/Installation-mit-Docker) · [Erste Schritte im Handbuch](https://github.com/FrankMudhenn/postfuchs/wiki/Erste-Schritte) · [Hilfe](https://github.com/FrankMudhenn/postfuchs/wiki/Hilfe)

[▶ Videorundgang ansehen (4:01 Min.)](https://postfuchs.fnord.red/#video) · [MP4 (51 MB)](site/videos/postfuchs-vorstellung.mp4)

[![Videorundgang durch PostFuchs mit einer Beispielrechnung und den zugehörigen Zahlungsdaten](site/videos/postfuchs-vorstellung.webp)](https://postfuchs.fnord.red/#video)

**PostFuchs kommt ohne jede Funktionsgarantie.**

## Was PostFuchs kann

- **Eingang.** [Richte deinen Netzwerk-Scanner ein](https://github.com/FrankMudhenn/postfuchs/wiki/Briefe-und-Scanner#direkt-vom-netzwerk-scanner), um Scans per SFTP an PostFuchs zu schicken. Du kannst auch PDFs und Handy-Fotos hochladen oder PDFs in einem überwachten Ordner ablegen. Ein eigener Eingang „Altbestand“ nimmt alte Unterlagen auf, ohne dass daraus offene Zahlungen entstehen.
- **Lesen und verstehen.** Die Texterkennung läuft auf deinem Server. Für die [Auswertung mit KI](https://github.com/FrankMudhenn/postfuchs/wiki/KI-und-Kosten) wählst du Anthropic oder OpenAI. Die KI erfasst Absender, Datum, Art des Briefs, Beträge, Fristen und Vertragsdaten. Unsichere Angaben sind gekennzeichnet. Du kannst alles von Hand korrigieren.
- **[Ablage](https://github.com/FrankMudhenn/postfuchs/wiki/Ablage).** Du kannst alle Briefe durchsuchen. PostFuchs vergibt Schlagworte und sortiert die Briefe nach Vorgängen. Rechnung und Mahnungen landen im selben Vorgang, egal in welcher Reihenfolge du scannst.
- **[Zahlungen](https://github.com/FrankMudhenn/postfuchs/wiki/Zahlungen).** Du findest Zahlungen nach Frist oder Briefdatum, mit Empfänger, IBAN und Verwendungszweck. Ist ein GiroCode verfügbar, kannst du ihn mit der Banking-App einlesen. Du kannst Zahlungen zurückstellen oder als bezahlt markieren. Hast du mehrere Zahlungen an denselben Empfänger mit einer Überweisung beglichen, kannst du diese als Sammelzahlung eintragen. PostFuchs warnt vor doppeltem Bezahlen und schlägt nach einer Mahnung den Restbetrag vor.
- **[Aufgaben](https://github.com/FrankMudhenn/postfuchs/wiki/Aufgaben).** Unter „Zu erledigen“ siehst du Termine und Fristen. Du kannst eigene Aufgaben anlegen und zu einem Brief Notizen mit Wiedervorlage erfassen.
- **[Absender](https://github.com/FrankMudhenn/postfuchs/wiki/Absender-und-Vertraege).** Du siehst, wer dir schreibt, welche Briefe du bekommen hast und was du schon bezahlt hast. Nennt ein bekannter Absender plötzlich eine andere Bankverbindung, warnt PostFuchs.
- **Verträge und Versicherungen.** Du siehst, welche Verträge du hast, was sie kosten und welche Briefe dazugehören.
- **Aufräumen und sichern.** Du kannst Briefe aus dem Papierkorb zurückholen, den Speicherplatz prüfen und eine [Sicherung auf dem NAS einrichten](https://github.com/FrankMudhenn/postfuchs/wiki/Sicherung).
- **Am Handy.** Du kannst PostFuchs im Heimnetz als Web-App installieren.

## Was mit deinen Briefen passiert

- PostFuchs läuft bei dir zu Hause. Briefe, Datenbank und Archiv liegen auf deinem Server.
- Zur Auswertung geht der Inhalt eines Briefs an den KI-Anbieter, den du eingestellt hast. Was du in den Eingang „privat“ gibst, wird nie an einen Anbieter gesendet. Für einen bereits eingelesenen Brief nutze „Doch privat“. Eine unveränderte Kopie der Originaldatei im privaten Eingang macht den vorhandenen Brief ebenfalls privat. Ein neuer Scan kann als eigener Brief eingehen. Was schon beim Anbieter angekommen ist, lässt sich nicht zurückholen.
- Originale werden nie verändert. PostFuchs überweist nie selbst Geld.

[Private Briefe](https://github.com/FrankMudhenn/postfuchs/wiki/Private-Briefe) bleiben für alle Konten im Haushalt sichtbar. Für getrennte Post brauchst du zwei Installationen.

## Versionen

Für den Alltag nimm die [aktuelle Freigabe](https://github.com/FrankMudhenn/postfuchs/releases/latest). Auf `main` läuft die Entwicklung. Teste diesen Stand mit Musterbriefen.

[Änderungen](CHANGELOG.md#deutsch) · [Fertiges Abbild mit Prüfsumme installieren](https://github.com/FrankMudhenn/postfuchs/wiki/Installation-mit-Docker#fertiges-abbild) · [PostFuchs aktualisieren](https://github.com/FrankMudhenn/postfuchs/wiki/Aktualisieren)

## Ausblick 2027

Die Pläne für 2027 können sich noch ändern.

- **Fragen an deine Briefe (geplant).** PostFuchs sucht für deine Frage zu Hause in deinen Briefen, schickt nur passende Ausschnitte an die KI und nennt in der Antwort den Brief, aus dem sie stammt.
- **E-Mail hinein und hinaus (geplant).** Ohne eigenes Postfach soll PostFuchs Dokumente vom Handy über „Teilen“ und E-Mails über eine Thunderbird-Erweiterung annehmen und Briefantworten als Entwurf an dein Mailprogramm übergeben, aus dem du sie selbst abschickst.
- **Getrennte Post in einer Instanz (angedacht, noch nicht begonnen).** Zwei Personen verwalten ihre Post im selben PostFuchs, ohne die des anderen zu sehen.

## Ausprobieren

Alle Konten in einem [Haushalt](https://github.com/FrankMudhenn/postfuchs/wiki/Haushalt) sehen dieselben Briefe, Zahlungen und Aufgaben. Zum Ausprobieren brauchst du weder Scanner noch KI-Schlüssel.

1. [Installiere PostFuchs mit Docker](https://github.com/FrankMudhenn/postfuchs/wiki/Installation-mit-Docker). Die Anleitung zeigt, wie du die vier Datenordner einrichtest und ein fertiges Abbild verwendest oder selbst aus dem Quelltext baust.
2. [Lege das erste Konto an](https://github.com/FrankMudhenn/postfuchs/wiki/Erste-Schritte#das-erste-konto-anlegen), bevor du die Adresse weitergibst. Wenn du dich von einem anderen Gerät aus anmeldest, [richte vorher HTTPS ein](https://github.com/FrankMudhenn/postfuchs/wiki/HTTPS-im-Heimnetz).
3. [Probiere einen Musterbrief aus](https://github.com/FrankMudhenn/postfuchs/wiki/Erste-Schritte#einmal-den-ganzen-weg-ausprobieren). Richte vor dem ersten echten Brief eine [Sicherung](https://github.com/FrankMudhenn/postfuchs/wiki/Sicherung) ein.

### Installation mit KI-Hilfe

Du kannst einem Assistenten die [Kurzfassung für die Installation](llms.txt) und den [Auftrag aus dem Handbuch](https://github.com/FrankMudhenn/postfuchs/wiki/Installation-mit-Docker#installation-mit-ki-hilfe) geben. Trage Passwörter und Schlüssel selbst ein. Auch der Einrichtungscode gehört in keinen Chat.

## Entwicklung

Für Entwicklung, Container und CI ist Node.js 26 vorgesehen. Die Version für die Entwicklung steht in `.nvmrc`.

```sh
npm install
npm run dev
```

Danach führt <http://localhost:5173> beim ersten Mal durch das Anlegen des ersten Kontos. Den Einrichtungscode findest du in der Ausgabe von `npm run dev`.

## Lizenz

PostFuchs steht unter der GNU Affero General Public License, Version 3 oder später (AGPL).
Du darfst PostFuchs nutzen, weitergeben und verändern.
Wenn du eine veränderte Fassung weitergibst oder anderen als Dienst im Netz anbietest, musst du ihnen auch den Quelltext unter derselben Lizenz anbieten.

Copyright (C) 2026 FrankMudhenn. Den vollständigen Text findest du in [`LICENSE`](LICENSE). Das [Paketverzeichnis der aktuellen Freigabe](https://github.com/FrankMudhenn/postfuchs/releases/latest) enthält die Lizenzangaben der verwendeten Bausteine.

## Spendier mir ein paar Token

PostFuchs ist kostenlos und entsteht mit bezahlten KI-Werkzeugen. Wenn du magst, gib über Liberapay etwas dazu: [Spendier mir ein paar Token](https://liberapay.com/Frank).

## Mehr dazu

- [Handbuch mit Bildern und Anleitungen](https://github.com/FrankMudhenn/postfuchs/wiki/Erste-Schritte)
- [HTTPS mit einem Vorschalt-Dienst einrichten](https://github.com/FrankMudhenn/postfuchs/wiki/HTTPS-im-Heimnetz)
- [Kalender einrichten](https://github.com/FrankMudhenn/postfuchs/wiki/Aufgaben#einen-termin-im-eigenen-kalender-sehen)
- [Sicherung und Wiederherstellung](https://github.com/FrankMudhenn/postfuchs/wiki/Sicherung)
- [Befehle und Regeln für die Mitarbeit](CLAUDE.md)
- [Sicherheitslücken melden](SECURITY.md)

<p align="center">
  <img src="assets/branding/maskottchen.png" alt="Das PostFuchs-Maskottchen" width="220">
</p>
