# PostFuchs

Digitaler Assistent für die eingehende Briefpost: Er liest gescannte PDFs, legt sie verschlagwortet ab und zeigt, was zu bezahlen ist.

Diese Datei fasst zusammen, was jede Person und jeder KI-Agent braucht, um am Code zu arbeiten. Für Coding-Agenten gelten zusätzlich die Verbote in `AGENTS.md`.

Beginne mit „Wozu PostFuchs da ist“ in `docs/konzept.md` und den „Grundsätzen“ in `docs/architektur.md`. Lies dann die Abschnitte zur betroffenen Funktion. Prüfe bei Änderungen am Verhalten die Aufrufer und mögliche Gegenbeispiele. Beziehe bei übergreifenden Änderungen die angrenzenden Bereiche ein. Widerspricht ein Kommentar dem beobachteten Verhalten, kläre die beabsichtigte Regel anhand von Produktziel, Anforderungen und Tests.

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

Wähle die Prüfung, die den Fehler tatsächlich erkennen kann. Bei einer Textkorrektur lies die Stelle im Zusammenhang und prüfe betroffene Links und Übersetzungen. Geänderte Installationsschritte erprobe in einer leeren Testumgebung. Bei einem Verhaltensfehler genügt es oft, einen bestehenden Test um den Fall zu erweitern.

1. **Erwartungswerte sind unabhängig.** Verwende feste Werte aus dem Issue oder einer externen Referenz. Leite sie nie aus dem getesteten Code, seinen Konstanten, den geprüften Daten oder einem Mock ab. Mehrere Tests dürfen von Hand festgelegte Sollwerte aus einer gemeinsamen Testdatei verwenden. So steht der erwartete Migrationsstand in `apps/server/test/expected-migrations.ts`, unabhängig vom Migrationsjournal.
2. **Nachgestellt (gemockt) werden nur Abhängigkeiten,** nie der Testgegenstand. Kein Test ohne Assertion. Browser-Tests mit nachgestelltem Server sind in Ordnung, solange sie das Verhalten der Oberfläche prüfen; wertlos sind sie, wenn sie nur den vorgegebenen Wert zurückprüfen.
3. **Fehler nachweisen.** Bei einem gewöhnlichen Fehler genügt ein Test, der vor der Korrektur aus dem erwarteten Grund fehlschlägt und danach besteht. Bei sicherheitskritischen Änderungen ist eine gezielte Bruch-Probe Pflicht. Setze zum Beispiel in der Testumgebung die geänderte Freigabeprüfung für die Analyse kurz außer Kraft. Prüfe, dass der Test den unerlaubten Versand an den nachgestellten Anbieter erkennt. Stelle die Prüfung wieder her und führe den Test erneut aus. Begrenze jede Bruch-Probe von Anfang an in Laufzeit und Speicherverbrauch.
4. **Ein roter Test wird nie grün gemacht,** indem die Erwartung an den Code angepasst wird.

Sicherheitskritisch sind bei PostFuchs: Login und Sitzungen, der Umgang mit dem API-Schlüssel, Dateipfade beim Einlesen und Ausliefern, und alles, was Briefinhalte nach außen schickt (auch die Trennung des Ordners „privat“).

### Browser-Tests

Bei jedem Pull Request und jedem Push auf `main` prüft GitHub Actions Chromium, Firefox und die Handy-Ansicht. Der Pflichtcheck `e2e` verlangt alle drei erfolgreichen Läufe. Lokale Läufe sind ergänzend. Aufbau, Ports, Sperre und der Grund für die Regeln unten stehen in `docs/browser-tests.md`.

- **Jeder Bereich der Oberfläche hat Playwright-Tests** für seine wichtigsten Wege. Decke einen behobenen Fehler dort ab, wo er sich zuverlässig nachstellen lässt. Prüfe etwa die Auswahl und das Übernehmen im Korb mit `apps/web/src/components/letter-assignment-dialog.test.tsx`. Für das Zusammenspiel von Browser und Server erweitere möglichst den passenden Playwright-Test.
- **Browser laufen nur über Playwright und nur ohne Fenster.** Keine direkt gestarteten Browser für Versuche oder Bildschirmfotos, kein `--headed`, kein `--ui`. In der Codex-Sandbox laufen Browser-Tests nur mit ausdrücklich im Auftrag gesetzter Netzfreigabe (`-c sandbox_workspace_write.network_access=true`) und in Arbeitsverzeichnissen ohne Zugangsdaten. Ohne Netzfreigabe bricht der Lauf mit einer Meldung ab.
- **Temporäre Dateien** gehören in das Verzeichnis aus `TMPDIR` bzw. unter `e2e/.tmp/`, nie direkt nach `/tmp`.
- **Höchstens 2 Worker pro Lauf.** `npm run test:e2e` lässt standardmäßig zwei Läufe je Rechner zu (`POSTFUCHS_E2E_MAX_RUNS`, 1 bis 4) und sucht freie Ports. Weitere Läufe warten auf einen Platz. Je Arbeitskopie läuft höchstens ein Lauf.
- **Lastmessungen getrennt von Browser-Läufen ausführen.** Die Platzvergabe gilt für `npm run test:e2e`. Vor Messreihen den freien Speicher mit `free -g` prüfen. Bei weniger als 8 GB „available“ warten.
- **Nach einem Browser-Absturz** (`coredumpctl list --since "10 minutes ago"`) keine weiteren Läufe starten, bis die Ursache klar ist.

So ergänzt ein Bereich eigene Tests:

1. Passende Testdatei in `e2e/tests/` erweitern oder für einen neuen Bereich `<bereich>.spec.ts` anlegen. Importiere `test` und `expect` aus `../support/fixtures`. Suche Elemente nach Rolle und sichtbarem Text (`getByRole`, `getByLabel`).
2. Ergänze bei Bedarf erfundene Daten in `e2e/seed/<bereich>.mjs`. Binde neue Module in `e2e/seed/index.mjs` ein. Erfundene PDFs kommen nach `e2e/fixtures/`. Nie echte Briefe.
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
- **Eigenständige Einstellungen** wie Schalter, Haken und Auswahlen speichern beim Anklicken nur sich selbst. Ist eine Bestätigung vorgesehen, wird die Änderung erst danach wirksam. Textfelder speicherst du mit dem zugehörigen Knopf. Das gilt auch für Auswahlen zu Zugangsdaten wie „Wohin“ bei der Sicherung oder die Kalenderwahl. Im Korb bleiben die Zuordnungen im Dialog ein Entwurf, bis du auf „Übernehmen“ klickst.
- **Laufende Knöpfe sind gesperrt:** Ein Knopf, der etwas auslöst, ist gesperrt, solange sein Vorgang läuft, und zeigt sichtbar, dass es läuft (nicht nur über Farbe, auch für Screenreader). Das gilt ebenso für sofort speichernde Schalter: Während sie speichern, nehmen sie keinen zweiten Klick an.

### Sprachen

- Texte der Oberfläche stehen in `apps/web/src/locales/<sprache>/` und werden über Übersetzungsschlüssel eingebunden. Neue Schlüssel gehören in alle Sprachen.
- Datum, Zahlen und Beträge werden mit der Region aus `formatLocale()` formatiert.
- Der Wächter prüft den Code mit `npm run lint` und die Sprachdateien mit `npm test`.
- Tests verwenden feste Erwartungen in der jeweils getesteten Sprache. Lies den erwarteten Text nie aus der Sprachdatei.
