<p align="center">
  <img src="assets/branding/readme-banner.png" alt="PostFuchs: ein Fuchs mit Brille sortiert Briefe in einen Ablagekasten" width="760">
</p>

**Deutsch** · [English](README.md)

# PostFuchs

PostFuchs liest deine gescannten Briefe, legt sie mit Schlagworten ab und zeigt dir, was du bezahlen musst, an wen und bis wann. Den passenden Brief siehst du gleich daneben.

## Was PostFuchs kann

- **Eingang:** Der Netzwerk-Scanner schickt seine Scans direkt an PostFuchs (eingebauter SFTP-Empfang, in der Oberfläche einrichtbar, Anleitung: [`docs/scanner-einrichten.md`](docs/scanner-einrichten.md)). Außerdem lassen sich PDFs und Handy-Fotos in der Oberfläche hochladen, und PostFuchs beobachtet einen Ordner, in den ein Scanner PDFs legen kann. Ein eigener Eingang „Altbestand“ nimmt alte Unterlagen auf, ohne dass daraus offene Zahlungen entstehen.
- **Lesen und verstehen:** Texterkennung auf dem eigenen Server, danach wertet eine KI den Brief aus: Absender, Datum, Art, Beträge, Fristen, Vertragsdaten. Den KI-Anbieter (Anthropic oder OpenAI) und den Schlüssel trägst du in der Oberfläche ein. Unsicher Gelesenes ist gekennzeichnet, und alles lässt sich von Hand korrigieren.
- **Ablage:** alle Briefe durchsuchbar, verschlagwortet und nach Vorgängen sortiert. Rechnung und Mahnungen landen im selben Vorgang, egal in welcher Reihenfolge du scannst.
- **Zahlungen** findest du nach Frist oder Briefdatum, mit Empfänger, IBAN und Verwendungszweck. Ist ein GiroCode verfügbar, kannst du ihn mit der Banking-App einlesen. Du kannst Zahlungen zurückstellen oder als bezahlt markieren. Hast du mehrere Zahlungen an denselben Empfänger mit einer Überweisung beglichen, kannst du diese als Sammelzahlung eintragen. PostFuchs warnt vor doppeltem Bezahlen und schlägt nach einer Mahnung den Restbetrag vor.
- **Aufgaben** mit Terminen und Fristen erscheinen unter „Zu erledigen“. Du kannst eigene Aufgaben anlegen und zu einem Brief Notizen mit Wiedervorlage erfassen.
- **Absender:** wer dir schreibt, mit allen Briefen und der Zahlungshistorie. Nennt ein bekannter Absender plötzlich eine andere Bankverbindung, warnt PostFuchs.
- **Verträge und Versicherungen:** die Übersicht, wo du was hast, was es kostet und welche Briefe dazugehören.
- **Aufräumen und sichern:** Papierkorb mit Wiederherstellen, Anzeige des Speicherplatzes und eine Sicherung auf ein NAS ([`docs/sicherung.md`](docs/sicherung.md)).
- **Am Handy nutzbar** im Heimnetz, als installierbare Web-App.

## Was mit deinen Briefen passiert

- PostFuchs läuft bei dir zu Hause. Briefe, Datenbank und Archiv liegen auf deinem Server.
- Zur Auswertung geht der Inhalt eines Briefs an den KI-Anbieter, den du eingestellt hast. Was du in den Eingang „privat“ gibst, wird nie an einen Anbieter gesendet. Für einen bereits eingelesenen Brief nutze „Doch privat“. Eine unveränderte Kopie der Originaldatei im privaten Eingang macht den vorhandenen Brief ebenfalls privat. Ein neuer Scan kann als eigener Brief eingehen. Was schon beim Anbieter angekommen ist, lässt sich nicht zurückholen.
- Originale werden nie verändert. PostFuchs überweist nie selbst Geld.

Mehr dazu im [Konzept](docs/konzept.md).

## Stand

Für wichtige Unterlagen nimm die neueste freigegebene Version unter [GitHub Releases](https://github.com/FrankMudhenn/postfuchs/releases). Solange dort keine Version steht, teste PostFuchs nur mit Musterbriefen.

Öffne PostFuchs über HTTPS, wenn du den KI-Schlüssel von einem anderen Gerät aus einträgst. Per HTTP kann jemand, der die Verbindung mitliest, den Schlüssel sehen. Ein Vorschalt-Dienst verschlüsselt die Verbindung zum Browser. [Anleitung zum Betrieb hinter einem Vorschalt-Dienst](docs/betrieb-hinter-proxy.md)

## Versionen

[Änderungen](CHANGELOG.md) · [Fertiges Abbild mit Prüfsumme installieren](docs/versionen.md)

`main` ist der Entwicklungsstand. Nennt die Freigabe ein Docker-Abbild für deinen Rechner, kannst du es anhand der Prüfsumme installieren. Die Schritte unter „Ausprobieren“ zeigen den Bau aus dem Quelltext. [Auf eine neue Fassung aktualisieren](docs/betrieb.md#auf-eine-neue-fassung-aktualisieren)

## Ausblick 2027

Das steht für 2027 auf dem Plan. Es sind Absichten, keine Zusagen.

- **Fragen an deine Briefe (geplant).** PostFuchs sucht für deine Frage zu Hause in deinen Briefen, schickt nur passende Ausschnitte an die KI und nennt in der Antwort den Brief, aus dem sie stammt.
- **E-Mail hinein und hinaus (geplant).** Ohne eigenes Postfach soll PostFuchs Dokumente vom Handy über „Teilen“ und E-Mails über eine Thunderbird-Erweiterung annehmen und Briefantworten als Entwurf an dein Mailprogramm übergeben, aus dem du sie selbst abschickst.
- **Getrennte Post in einer Instanz (angedacht, noch nicht begonnen).** Zwei Personen verwalten ihre Post im selben PostFuchs, ohne die des anderen zu sehen.

## Ausprobieren

Eine Instanz ist ein gemeinsamer Haushalt: Alle Konten sehen dieselbe Post, dieselben Zahlungen und Aufgaben. Wer PostFuchs zu zweit mit getrennter Post nutzen möchte, startet heute einfach zwei Instanzen – jede Person ihre eigene.

1. Das Repo mit `git clone https://github.com/FrankMudhenn/postfuchs.git` holen und in den Ordner `postfuchs` wechseln. Für eine freigegebene Fassung deren Git-Tag wählen, zum Beispiel `git checkout v1.0.0`.
2. `.env.example` nach `.env` kopieren.
3. Die vier Ordner unter `postfuchs-daten/` anlegen und dem Konto mit der Nummer 1000 geben.
4. PostFuchs mit `docker compose up -d --build` starten.
5. <http://localhost:3000> öffnen und sofort das erste Konto mit dem Einrichtungscode aus `docker compose logs postfuchs` anlegen.

**Ausführliche Anleitung** mit allen Befehlen und Prüfschritten: [PostFuchs selbst betreiben](docs/betrieb.md)

### Installation mit KI-Hilfe

Die [README](README.md) und die [Kurzfassung für Assistenten](llms.en.txt) gibt es auch auf Englisch.

Ein KI-Assistent kann dich Schritt für Schritt durch die Installation führen. Gib ihm die Adresse dieses Repos und die Kurzfassung [`llms.txt`](llms.txt). Einen fertigen Auftrag zum Kopieren und die Regeln für den Assistenten findest du unter [Installation mit KI-Hilfe](docs/installation-mit-ki.md). Schlüssel und Passwörter trägst du immer selbst ein, nie in den Chat.

Für Entwicklung, Container und CI ist Node.js 26 vorgesehen. Die Version für die Entwicklung steht in `.nvmrc`.

```sh
npm install
npm run dev
```

Danach führt <http://localhost:5173> beim ersten Mal durch das Anlegen des ersten Kontos. Den Einrichtungscode findest du in der Ausgabe von `npm run dev`.

Wenn du PostFuchs von einem anderen Gerät im Heimnetz öffnest, richte HTTPS ein. [HTTPS einrichten](docs/betrieb-hinter-proxy.md)

## Lizenz

PostFuchs steht unter der GNU Affero General Public License, Version 3 oder später (AGPL).
Du darfst PostFuchs nutzen, weitergeben und verändern.
Wenn du eine veränderte Fassung weitergibst oder anderen als Dienst im Netz anbietest, musst du ihnen auch den Quelltext unter derselben Lizenz anbieten.

Copyright (C) 2026 FrankMudhenn. Den vollständigen Text findest du in [`LICENSE`](LICENSE). Lizenzen der verwendeten Bausteine: [`docs/lizenzen.md`](docs/lizenzen.md).

## Spendier mir ein paar Token

PostFuchs ist kostenlos und entsteht mit bezahlten KI-Werkzeugen. Wenn du magst, gib über Liberapay etwas dazu: [Spendier mir ein paar Token](https://liberapay.com/Frank).

## Mehr dazu

- [Handbuch auf Deutsch und Englisch](docs/wiki/Home.md) mit Bildern und Anleitungen für den Alltag
- [PostFuchs selbst betreiben](docs/betrieb.md): Einrichten, Update, Sicherheit im Heimnetz
- [Installation mit KI-Hilfe](docs/installation-mit-ki.md)
- [Konzept](docs/konzept.md): Zielbild, Ablauf, Datenschutz
- [Architektur und Stack](docs/architektur.md)
- [Betrieb hinter einem Vorschalt-Dienst](docs/betrieb-hinter-proxy.md)
- [Scanner einrichten](docs/scanner-einrichten.md)
- [Kalender einrichten](docs/kalender-einrichten.md)
- [Sicherung und Wiederherstellen](docs/sicherung.md)
- [Browser-Tests](docs/browser-tests.md)
- [Befehle und Regeln für die Mitarbeit](CLAUDE.md)
- [Sicherheitslücken melden](SECURITY.md)

<p align="center">
  <img src="assets/branding/maskottchen.png" alt="Das PostFuchs-Maskottchen" width="220">
</p>
