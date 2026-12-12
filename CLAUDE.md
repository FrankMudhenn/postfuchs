# PostFuchs

Digitaler Assistent für die eingehende Briefpost: Er liest gescannte PDFs, legt sie verschlagwortet ab und zeigt, was zu bezahlen ist.

Diese Datei fasst zusammen, was jede Person und jeder KI-Agent braucht, um am Code zu arbeiten. Für Coding-Agenten gelten zusätzlich die Verbote in `AGENTS.md`.

- Zielbild: `docs/konzept.md`
- Stack, Aufbau und Grundsätze: `docs/architektur.md`
- Browser-Tests: `docs/browser-tests.md`

Lies Konzept und Architektur, bevor du etwas baust.

## Sprache

- Die Ausgangssprache der Oberfläche ist Deutsch. Weitere Sprachen kommen aus Sprachdateien. Die deutsche Oberfläche duzt, ohne Fachjargon. Doku, Issues und Commits sind auf Deutsch.
- Code, Bezeichner und Code-Kommentare: Englisch.

## Befehle

Im Wurzelverzeichnis, nach `npm install` (Node-Version: `.nvmrc`):

| Befehl | Zweck |
|---|---|
| `npm run dev` | Server und Oberfläche mit Neuladen starten (Oberfläche auf Port 5173, `/api` geht an den Server auf 3000) |
| `npm run build` | Oberfläche und Server bauen |
| `npm start` | gebaute Fassung starten (braucht die Umgebungsvariablen, siehe `.env.example`) |
| `npm test` | alle Tests einmal |
| `npm run lint` / `npm run format` | ESLint und Prettier prüfen / Formatierung anwenden |
| `npm run typecheck` | Typprüfung für Server, Oberfläche, `packages/shared` und `e2e` |
| `npm run check` | Lint und Format, Lizenzen, interne Angaben, Typprüfung, Tests und Build |
| `npm run test:e2e` | Baut, startet Testserver und Oberfläche, testet mit Playwright in Chromium, Firefox und der Handy-Ansicht und räumt auf. Standardmäßig passen zwei Läufe zugleich auf einen Rechner. Der Befehl gehört nicht zu `check`. |
| `npm run db:generate` | Migration aus `apps/server/src/db/schema.ts` erzeugen |
| `npm run site:shots` | Bildschirmfotos für die Projekt-Webseite (`site/`) neu aufnehmen: baut, startet den Testserver „webseite“ mit erfundenen Daten und nimmt mit Firefox ohne Fenster auf. Vor dem Einchecken jedes Bild ansehen. |
| `npm run icons -w @postfuchs/web` | App-Symbole aus `assets/branding/icon.png` neu erzeugen |

Gemeinsame Datendefinitionen (Zod-Schemas) gehören nach `packages/shared` und werden von Server und Oberfläche als `@postfuchs/shared` importiert, nie doppelt geschrieben. Bibliotheken und Konfiguration: `docs/architektur.md`.

Migrationen bekommen die nächste freie Nummer ohne Lücken. Kommt beim Einholen von `main` eine fremde Migration dazu, wird die eigene neu erzeugt.

## Tests

Ein tautologischer Test kann nicht fehlschlagen, weil der erwartete Wert aus derselben Quelle stammt wie der geprüfte Code. Solche Tests sind verboten:

1. **Erwartungswerte stehen als feste Werte** aus dem Issue oder einer externen Referenz im Test, nie berechnet mit dem getesteten Code, dessen Konstanten oder einem Mock. Ersetzt eine Änderung einen wörtlichen Erwartungswert durch einen Funktionsaufruf oder Import, ist das ein Fehler.
2. **Nachgestellt (gemockt) werden nur Abhängigkeiten,** nie der Testgegenstand. Kein Test ohne Assertion. Browser-Tests mit nachgestelltem Server sind in Ordnung, solange sie das Verhalten der Oberfläche prüfen; wertlos sind sie, wenn sie nur den vorgegebenen Wert zurückprüfen.
3. **Bruch-Probe:** Bei neuen Tests wird die geprüfte Stelle absichtlich gebrochen, um zu zeigen, dass der Test rot wird. Bei sicherheitskritischem Code ist das Pflicht. Eine Bruch-Probe hat immer eine feste Obergrenze: nie eine Endlosschleife und nie unbegrenzter Speicherverbrauch.
4. **Ein roter Test wird nie grün gemacht,** indem die Erwartung an den Code angepasst wird.

Sicherheitskritisch sind bei PostFuchs: Login und Sitzungen, der Umgang mit dem API-Schlüssel, Dateipfade beim Einlesen und Ausliefern, und alles, was Briefinhalte nach außen schickt (auch die Trennung des Ordners „privat“).

### Browser-Tests

Bei jedem Pull Request und jedem Push auf `main` prüft GitHub Actions Chromium, Firefox und die Handy-Ansicht. Der Pflichtcheck `e2e` verlangt alle drei erfolgreichen Läufe. Lokale Läufe sind ergänzend. Aufbau, Ports, Sperre und der Grund für die Regeln unten stehen in `docs/browser-tests.md`.

- **Jeder Bereich der Oberfläche hat Playwright-Tests** für seine wichtigsten Wege. Ein behobener Fehler bekommt einen Test, der ihn künftig erkennt.
- **Browser laufen nur über Playwright und nur ohne Fenster.** Keine direkt gestarteten Browser für Versuche oder Bildschirmfotos, kein `--headed`, kein `--ui`. In der Codex-Sandbox laufen Browser-Tests nur mit ausdrücklich im Auftrag gesetzter Netzfreigabe (`-c sandbox_workspace_write.network_access=true`) und in Arbeitsverzeichnissen ohne Zugangsdaten. Ohne Netzfreigabe bricht der Lauf mit einer Meldung ab.
- **Temporäre Dateien** gehören in das Verzeichnis aus `TMPDIR` bzw. unter `e2e/.tmp/`, nie direkt nach `/tmp`.
- **Höchstens 2 Worker pro Lauf.** `npm run test:e2e` lässt standardmäßig zwei Läufe je Rechner zu (`POSTFUCHS_E2E_MAX_RUNS`, 1 bis 4) und sucht freie Ports. Weitere Läufe warten auf einen Platz. Je Arbeitskopie läuft höchstens ein Lauf.
- **Lastmessungen getrennt von Browser-Läufen ausführen.** Die Platzvergabe gilt für `npm run test:e2e`. Vor Messreihen den freien Speicher mit `free -g` prüfen. Bei weniger als 8 GB „available“ warten.
- **Nach einem Browser-Absturz** (`coredumpctl list --since "10 minutes ago"`) keine weiteren Läufe starten, bis die Ursache klar ist.

So ergänzt ein Bereich eigene Tests:

1. Testdatei `e2e/tests/<bereich>.spec.ts` anlegen, `test` und `expect` aus `../support/fixtures` importieren. Locator nach Rolle und sichtbarem Text (`getByRole`, `getByLabel`), nicht nach CSS-Klassen.
2. Braucht der Test Daten: ein Modul `e2e/seed/<bereich>.mjs` mit erfundenen Daten anlegen und in `e2e/seed/index.mjs` anhängen. Erfundene PDFs kommen nach `e2e/fixtures/`. Nie echte Briefe.
3. Ändert sich das Schema, werden die Seeds in derselben Änderung angepasst.
4. Bei Bedarf lokal eine einzelne Datei in einer Ansicht prüfen, etwa mit `npm run test:e2e -- e2e/tests/<datei> --project=chromium`.

## Regeln für den Code

- **Nie echte Briefe ins Repo.** Testdaten sind erfunden: keine echten Briefe, Namen, Adressen oder Kontodaten.
- **Kein Briefinhalt in Logs** und keine Zugangsdaten im Repo.
- **Die KI-Anbieter** (Anthropic und OpenAI) werden nur über ihr offizielles SDK aufgerufen. Tests rufen sie nie echt auf.
- **Originale PDFs sind unveränderlich** (siehe `docs/architektur.md`, Grundsätze).
- **Keine privaten Angaben in eingecheckten Dateien:** keine echten Adressen aus dem eigenen Netz, Gerätenamen oder Benutzernamen. Beispieladressen kommen aus `192.0.2.0/24` (RFC 5737), oder es steht ein Platzhalter wie `192.168.x.y` da. `npm run check:interna` findet Adressen aus privaten Netzen (IPv4 und IPv6), Rechnernamen wie `*.local` oder `*.fritz.box` und Wörter aus einer privaten Arbeitsweise; Gerätenamen und Benutzernamen fallen ihm nicht auf.

## Regeln für die Oberfläche

- **Keine schwebenden Leisten:** Keine Leisten, die mit `sticky` oder `fixed` dauerhaft über dem Inhalt stehen. Über dem Inhalt liegen dürfen nur Dialoge und der Hinweis nach dem Speichern. Dieser Hinweis verdeckt nie, was man gerade bedient. „Gespeichert“ verschwindet von selbst, eine Fehlermeldung bleibt, bis man sie schließt. Die Navigation steht auch am Handy oben in der Kopfzeile und scrollt mit weg.
- **Sofort speichern:** Schalter, Haken und Auswahlen speichern beim Anklicken, und zwar nur sich selbst. Textfelder speichern nur mit ihrem Knopf. Eine Auswahl, die zu Zugangsdaten gehört (etwa „Wohin“ bei der Sicherung oder die Kalenderwahl), wird mit deren Knopf gespeichert.
- **Laufende Knöpfe sind gesperrt:** Ein Knopf, der etwas auslöst, ist gesperrt, solange sein Vorgang läuft, und zeigt sichtbar, dass es läuft (nicht nur über Farbe, auch für Screenreader). Das gilt ebenso für sofort speichernde Schalter: Während sie speichern, nehmen sie keinen zweiten Klick an.

### Sprachen

- Texte der Oberfläche stehen in `apps/web/src/locales/<sprache>/` und werden über Übersetzungsschlüssel eingebunden. Neue Schlüssel gehören in alle Sprachen.
- Datum, Zahlen und Beträge werden mit der Region aus `formatLocale()` formatiert.
- Der Wächter prüft den Code mit `npm run lint` und die Sprachdateien mit `npm test`. `apps/web/i18n-pending.json` listet die Dateien, die noch umgestellt werden müssen. Die Liste wird nur kürzer. Nach der Umstellung einer Datei wird ihr Eintrag gestrichen.
- Tests erwarten englische Texte als feste Werte und lesen die Erwartung nie aus der Sprachdatei.
