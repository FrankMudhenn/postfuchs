[Inhalt](Home.md) · [English](Updating.md)

# PostFuchs aktualisieren

Unter **Einstellungen** → **Über PostFuchs** siehst du die installierte Version. Vergleiche sie mit den [Veröffentlichungen auf GitHub](https://github.com/FrankMudhenn/postfuchs/releases) und lies die [Änderungen](https://github.com/FrankMudhenn/postfuchs/blob/main/CHANGELOG.md). `main` ist der Entwicklungsstand.

Die folgenden Schritte gelten für Docker Compose mit einem selbst gebauten PostFuchs. Nutzt du ein fertiges Abbild mit Prüfsumme, folge der [Anleitung für das Abbild](https://github.com/FrankMudhenn/postfuchs/blob/main/docs/versionen.md#update-und-rückkehr).

## Vorher einen Rückweg schaffen

1. Warte laufende Uploads ab. Bitte alle im Haushalt, offene Eingaben zu speichern und bis zum Ende des Updates keine neuen Briefe einzulesen.
2. Erstelle eine [frische Sicherung](Sicherung.md) oder ohne NAS eine [Kopie von Hand](https://github.com/FrankMudhenn/postfuchs/blob/main/docs/betrieb.md#kopie-von-hand-ohne-nas). Bei Fehlern, ausgelassenen Dateien oder beschädigten Kopien behebe zuerst das Problem. Notiere den Zeitpunkt der Sicherung.
3. Notiere im Ordner `postfuchs` auf dem Server mit `git log -1 --oneline` den bisherigen Stand. Bewahre Änderungen an der Serverkonfiguration gesondert auf.

## Eine veröffentlichte Version übernehmen

Führe die Befehle im Ordner `postfuchs` einzeln aus. Ersetze `VERSION` durch den vollständigen Versionsnamen der gewählten Veröffentlichung einschließlich des führenden `v`. Gibt es noch keine Veröffentlichung, bleib für den Testbetrieb bei der [Anleitung zum Entwicklungsstand](https://github.com/FrankMudhenn/postfuchs/blob/main/docs/betrieb.md#auf-eine-neue-fassung-aktualisieren).

```sh
git fetch --tags
git checkout VERSION
docker compose up -d --build
docker compose ps
```

Brich bei einer Fehlermeldung ab. Meldet Git lokale Änderungen, sichere sie vor dem Versionswechsel und lies die [Hinweise zu eigenen Anpassungen](https://github.com/FrankMudhenn/postfuchs/blob/main/docs/betrieb.md#auf-eine-neue-fassung-aktualisieren).

## Prüfen, ob alles wieder läuft

- Nach dem Start zeigt `docker compose ps` beim Dienst `postfuchs` **healthy**. Das kann ein paar Minuten dauern.
- Nutze im Browser bei Bedarf **Neu laden**, nachdem du Eingaben gespeichert hast. Prüfe Version und Anmeldung, öffne einen bekannten Brief und sieh unter **Einstellungen** → **Scanner** und **Speicher und Sicherung** nach, ob beide eingerichtet sind.
- Startet die neue Fassung nicht, prüfe das Serverprotokoll mit `docker compose logs postfuchs`. Teile keine vollständigen Protokolle. Für die [Rückkehr zur älteren Fassung](https://github.com/FrankMudhenn/postfuchs/blob/main/docs/betrieb.md#zurück-zu-einer-älteren-fassung) kann nach einer Datenbankumstellung die Sicherung von **vor** dem Update nötig sein. Änderungen seit diesem Stand fehlen nach dem Zurückspielen.

---

[Inhalt](Home.md) · [Häufige Probleme lösen](Hilfe.md)
