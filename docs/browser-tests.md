# Browser-Tests (Playwright)

Stand: 2026-12-12.

PostFuchs hat automatische Tests, die die Oberfläche in echten Browsern bedienen. Sie fangen ab, wenn etwas kaputtgeht, das schon einmal funktioniert hat (Regressionstests).

## Prüfung in GitHub Actions

Bei jedem Pull Request und jedem Push auf `main` prüft GitHub Actions Chromium, Firefox und die Handy-Ansicht parallel. Für jede Ansicht führt ein eigener GitHub-Runner mit `npm run test:e2e -- --project=<Ansicht>` alle zugehörigen Tests aus. Scheitert ein Lauf, laufen die anderen weiter. Der Pflichtcheck `e2e` wird nur grün, wenn alle drei Läufe erfolgreich sind. Fehlt ein Lauf oder wird er übersprungen oder abgebrochen, schlägt die Prüfung fehl.

So prüft die CI auch die schmale Navigation und die Regel gegen schwebende Leisten am Handy sowie den Inhalt der Zwischenablage in Chromium. Manche Tests laufen nur in Firefox, etwa die Prüfung des App-Manifests und die Änderung der Sicherungseinstellungen auf dem Testserver.

Die Berichte findest du beim jeweiligen Workflow-Lauf als `playwright-ergebnisse-<Ansicht>-<Versuch>`, zum Beispiel `playwright-ergebnisse-mobile-1`. GitHub bewahrt sie 14 Tage lang auf. Auch wenn ein Test erst bei der Wiederholung bestanden hat, kannst du den ersten Versuch im Bericht nachsehen.

## Ergänzende lokale Läufe

Die Browser-Tests haben einen eigenen Befehl außerhalb von `npm run check`. Lokal kannst du neue Tests ausprobieren oder Fehler untersuchen. Vor einem Pull Request und nach einem Merge ist kein zusätzlicher lokaler Durchlauf nötig. Für eine einzelne Datei in der Handy-Ansicht genügt `npm run test:e2e -- e2e/tests/navigation.spec.ts --project=mobile`.

Auf einem neuen Rechner lädst du einmal die passenden Browser herunter (rund 300 MB).

```sh
npx playwright install chromium firefox
```

Mit dem folgenden Befehl prüfst du alle drei Ansichten.

```sh
npm run test:e2e
```

Der Befehl baut Oberfläche und Server, startet beides mit frischen Test-Datenbanken und erfundenen Testdaten, lässt die Tests in drei Ansichten laufen und beendet danach alles wieder:

| Ansicht | Browser |
|---|---|
| `chromium` | Chrome am Rechner |
| `firefox` | Firefox am Rechner |
| `mobile` | Chrome auf Android (Pixel 7: schmaler Bildschirm, Touch) |

Safari/WebKit ist bewusst nicht dabei: Die Handy-Ansicht wird unter Android geprüft.

Die Browser-Tests laufen standardmäßig auf Deutsch (`locale: 'de-DE'` in `playwright.config.ts`), und `e2e/tests/sprache.spec.ts` prüft die wichtigsten Wege auf Englisch.

Die Browser laufen immer ohne Fenster. Die Testumgebung liegt während des Laufs in `e2e/.run/`, temporäre Browserdateien in `e2e/.tmp/<Nummer>`; beides wird danach gelöscht, Reste abgebrochener Läufe beim nächsten Start. Die Zwischenspeicher `e2e/.tmp/transform-cache` (Playwright) und `e2e/.tmp/node-compile-cache` (Node) liegen außerhalb des jeweiligen Lauf-Ordners und bleiben für den nächsten Start erhalten. Deshalb immer über `npm run test:e2e` starten, nicht direkt mit `npx playwright test`: Sonst landet dieser Zwischenspeicher in `/tmp`. Ergebnisse von fehlgeschlagenen Tests (Bildschirmfoto, Ablaufprotokoll, Bericht) landen in `e2e/.output/`; den Bericht öffnet `npx playwright show-report e2e/.output/report`.

## Mehrere Arbeitskopien auf einem Rechner

**Zwei Läufe zugleich.** Mit `POSTFUCHS_E2E_MAX_RUNS` lässt sich die Grenze auf 1 bis 4 Läufe setzen. Eine niedrigere Grenze eines laufenden Durchgangs gilt auch für neue Läufe. Jeder Lauf belegt ab dem Bauen einen Platz. Die Platzdateien liegen im Heimverzeichnis unter `~/.cache/postfuchs/`. Die alte Sperrdatei `browser-tests.lock` ist Platz 1. Dadurch zählen auch Läufe mit älteren Fassungen des Startskripts mit. Die weiteren Dateien heißen `browser-tests-2.lock` bis `browser-tests-4.lock`.

**Warten auf einen Platz.** Die Warteschlange berücksichtigt zuerst die ältesten Einträge. Die Meldung zeigt, wie viele Läufe davor warten. Alle 5 Minuten erscheint eine Fortschrittszeile. Erst nach 4 Stunden bricht der wartende Lauf ab. Ein weiterer Lauf aus derselben Arbeitskopie wartet, bis der erste fertig ist. Läuft schon ein anderer Lauf, wartet ein neuer außerdem, solange die mittlere Last der letzten Minute mindestens 16 beträgt oder weniger als 10 GB Speicher frei sind. Ein Lauf allein startet immer.

**Aufräumen beim Start.** Verwaiste Platzdateien werden entfernt. Vor dem Warten und noch einmal zu Beginn des Laufs werden Testserver und Playwright eines abgebrochenen Laufs beendet (ein Lauf, über dem kein `run-e2e.mjs` mehr läuft). Die Testserver speichern ihre Lauf-Kennung in `e2e/.run/<pid>/run-id`. So findet jeder Lauf seinen eigenen Scan-Ordner. Verliert ein Lauf nach langem Anhalten seinen Platz, bricht er ab, während ein wartender Lauf seinen verlorenen Eintrag an derselben Stelle der Warteschlange wieder anlegt.

Pro Lauf sind höchstens 2 Worker erlaubt, lokal wie in der CI. Die Platzvergabe und das Beenden verwaister Testserver entfallen mit gesetzter Umgebungsvariable `CI`, auch lokal mit `CI=1`.

**Eigene Ports je Lauf.** Jeder Lauf sucht sich freie Ports für alle Testserver und ihre Oberflächen, und zwar unterhalb des Bereichs, den das Betriebssystem für ausgehende Verbindungen vergibt (unter Linux ab 32768), damit ihm keine andere Verbindung einen Port wegnimmt, bevor die Server starten; der Scanner-Empfang (SFTP) nimmt ohnehin einen freien Port. Es gibt keinen festen Port mehr, den man vorher prüfen müsste. Jeder Lauf bekommt außerdem eine eigene Kennung, die seine Testserver in jeder Antwort mitschicken (`x-postfuchs-test-run`). Bevor die Tests beginnen, prüft `e2e/support/global-setup.ts`, dass auf allen Ports die Server dieses Laufs antworten; sonst bricht der Lauf ab, statt gegen einen fremden Server zu testen.

Das alles erledigt `e2e/support/run-e2e.mjs`, das hinter `npm run test:e2e` steht. Ein direkt gestartetes `npx playwright test` bricht deshalb mit einem Hinweis ab.

## Testserver

| Server | Testdaten | Wofür |
|---|---|---|
| Hauptserver | alle Module aus `e2e/seed/index.mjs` | die übrigen Tests |
| Ablage-Server | nur `basis.mjs` und `ablage.mjs` | `ablage.spec.ts` und `ablage-seiten.spec.ts` |
| Regalstart-Server | nur `regal-start.mjs` | erstes Öffnen des Regals in `regal.spec.ts` |
| Notiz-Server | nur `notizen.mjs` | Verlauf und Wiedervorlagen in `notizen.spec.ts` bei einer festen Uhrzeit |
| Webseite-Server für Deutsch und Englisch | je ein Haushalt aus `webseite.mjs` | Bildschirmfotos der Projekt-Webseite (`npm run site:shots`) bei fester Uhrzeit, nur mit `playwright.site.config.ts` |

Der Ablage-Server startet mit **4.998 Briefen**. `basis.mjs` liefert einen Brief, `ablage.mjs` weitere 4.973 gleichartige Briefe und 24 gezielt vorbereitete Beispiele. Dazu gehören die drei Wiederholungsbriefe, einer je Ansicht. Den Altbestand lädt nur der Hauptserver.

`ablage.spec.ts` und `ablage-seiten.spec.ts` prüfen die feste Gesamtzahl unabhängig von der Erzeugung der Testdaten. So fällt ein fehlender Brief auch nach dem Zurücksetzen der Filter und auf der letzten Seite auf. Tests, die Briefe hinzufügen oder löschen, laufen auf dem Hauptserver, zum Beispiel `ablage-upload.spec.ts`.

Die Platzvergabe lässt pro Arbeitskopie nur einen Lauf zugleich zu. So bleiben die Ergebnisse in `e2e/.output/` vor Überschreiben geschützt.

## Anmeldung in den Tests

Fast alle Seiten liegen hinter der Anmeldung. Die Tests melden sich mit den erfundenen Konten aus `e2e/seed/konten.mjs` an (Passwort steht dort), über `signIn` aus `e2e/support/session.ts`. Die Bremse gegen Passwort-Ausprobieren gilt auch hier, und alle Anfragen kommen von `127.0.0.1`: höchstens 10 fehlgeschlagene Passwortprüfungen je Benutzername und 50 insgesamt in 15 Minuten. Anmeldungen und Passwortbestätigungen für Kontoanlage, Deaktivierung und Passwortwechsel nutzen dieselben Zähler. Tests mit absichtlich falschem Passwort nehmen deshalb ein eigenes Testkonto und bleiben selten.

## Fehler im Browser

Die Prüfung in `e2e/support/fixtures.ts` gilt für alle Tabs. Ungefangene JavaScript-Ausnahmen und unerwartete Konsolenfehler lassen den Test scheitern. Für selbst angelegte Browserkontexte nutzt du `withCheckedContext` schon vor dem Öffnen des ersten Tabs. Die Funktion räumt die Routen auf und schließt den Kontext.

Erwartest du einen HTTP-Fehler, prüfe mit `network.httpError` den auslösenden Schritt bis zur sichtbaren Reaktion. Gib Seite, Methode, Pfad und Status an. Die passende Browsermeldung darf einmal erscheinen oder ganz ausbleiben. Prüfe danach, was mit den Daten passiert ist. Für gezielt abgebrochene Anfragen gibt es `network.aborted`. Mit `network.whileOffline` schaltest du für einen Schritt das Netz ab. Alle Fehlerprüfungen bleiben dabei aktiv.

## Aufbau

| Ort | Inhalt |
|---|---|
| `playwright.config.ts` | Ansichten, Ports, Start von Server und Oberfläche |
| `e2e/tests/` | die Tests, eine Datei je Bereich (`*.spec.ts`) |
| `e2e/support/` | Startskript des Laufs (`run-e2e.mjs`), Sperre, Startskript der Testserver und gemeinsame Hilfen |
| `e2e/seed/` | erfundene Testdaten, ein Modul je Paket |
| `e2e/fixtures/` | erfundene PDFs für spätere Pakete |

Jeder Testserver ist der gebaute Server im Modus `test`, ohne API-Schlüssel. Im Modus `test` erreicht der Server keinen KI-Anbieter: Jeder Aufruf an Anthropic oder OpenAI scheitert, als wäre das Netz weg. Ein in den Tests eingetragener Schlüssel löst deshalb nie einen echten Aufruf aus. Die Oberfläche ist die gebaute Fassung, ausgeliefert von je einem `vite preview`, das `/api` an seinen Testserver weiterreicht.

## Browser-Tests in der Codex-Sandbox mit Netzfreigabe

Browser laufen nur über Playwright (`npm run test:e2e`) und nur ohne Fenster.

**Ursache (belegt am 2026-11-21):** Die Netzsperre der Codex-Sandbox blockiert unter Linux auch Aufrufe für lokale Verbindungen. Beim Lauschen scheiterte `listen` mit `EPERM`. Chromium braucht lokale Verbindungen zwischen seinen Teilprozessen und brach beim Schließen einer Verbindung mit `shutdown: Operation not permitted` ab. Firefox stürzte beim Einrichten seiner Absturzmeldung ab (`CrashReporter::OOPInit`), die ebenfalls eine lokale Verbindung aufbaut. Solche Abstürze können auch bei Browsern ohne Fenster einen Dialog auf dem Desktop auslösen.

**Minimalversuch vom 2026-11-29:** Mit `-c sandbox_workspace_write.network_access=true` liefen Chromium und Firefox in der Codex-Sandbox stabil.

**Prüfung vor dem Lauf:** Das Startskript und der Hauptprozess von Playwright erkennen Codex an `CODEX_SANDBOX`, `CODEX_SANDBOX_NETWORK_DISABLED`, `CODEX_THREAD_ID` oder `CODEX_CI`. Ist `CODEX_SANDBOX_NETWORK_DISABLED` gesetzt, bricht der Lauf sofort mit einer Meldung ab. Bei den anderen Kennzeichen prüft ein kurzer Versuch, ob eine lokale Verbindung zu `127.0.0.1` aufgebaut werden kann, Daten in beide Richtungen fließen und sich die Verbindung schließen lässt. Scheitert der Versuch, erscheint dieselbe Meldung. Ohne eines dieser Kennzeichen entfällt die Prüfung. Benennt eine künftige Codex-Fassung diese Variablen um, greift sie nicht mehr; dann schützt nur noch die Regel in `AGENTS.md`.

**Eigene Prozessnummern in der Sandbox (belegt am 2026-11-29):** Die Sandbox hat einen eigenen Raum für Prozessnummern; ein Lauf darin sieht die Prozesse anderer Läufe nicht und hielt deren Platz deshalb für verwaist. Jeder Platz und jeder Eintrag der Warteschlange vermerkt deshalb seinen Raum (`pidNamespace`). Als Lebenszeichen aktualisiert ein Lauf die Änderungszeit seines Warteschlangen-Eintrags bei jeder Platzprüfung und die seiner Platzdatei alle 30 Sekunden. Die Platzvergabe entfernt den Eintrag eines abgebrochenen Laufs aus einem anderen Raum für Prozessnummern frühestens, wenn sein Lebenszeichen mindestens 5 Minuten alt ist und der wartende Lauf dessen Änderungszeit selbst 5 Minuten lang unverändert gesehen hat, wobei die Zeit im Ruhezustand für die Beobachtung nicht mitzählt. Für ältere Einträge ohne Lebenszeichen gelten weiterhin 2 Stunden ab dem Belegen eines Platzes und 4,5 Stunden ab dem Einreihen. Fassungen des Startskripts ohne `pidNamespace` würden den Platz eines Laufs aus der Sandbox als verwaist entfernen; Browser-Läufe in der Sandbox deshalb erst, wenn die anderen Arbeitskopien diesen Stand haben.

**Freigaben beim Aufruf von Codex:**

- `-c sandbox_workspace_write.network_access=true` gibt vollen Internetzugang. Die Sandbox schränkt nur das Schreiben ein, nicht das Lesen: Alles, was das Benutzerkonto lesen kann, auch außerhalb des Arbeitsverzeichnisses (etwa Anmeldedaten von Werkzeugen im Heimverzeichnis oder `.env`-Dateien anderer Arbeitskopien), könnte mit der Freigabe ins Netz gelangen. Der Auftrag muss die Freigabe deshalb ausdrücklich setzen. Sie ist nur für Aufträge zulässig, die Browser-Tests schreiben oder reparieren, nur in Arbeitsverzeichnissen ohne Zugangsdaten (keine `.env`-Dateien, keine Schlüssel), und nur mit Auftragstexten, die nichts aus fremden Quellen ungeprüft übernehmen.
- Das Verzeichnis der Platzdateien liegt außerhalb des Arbeitsverzeichnisses und ist in der Sandbox schreibgeschützt (belegt am 2026-11-29: `EROFS`). Es wird deshalb immer zusätzlich freigegeben: `-c 'sandbox_workspace_write.writable_roots=["<Verzeichnis>"]'` mit dem tatsächlichen Pfad, üblicherweise `~/.cache/postfuchs` ausgeschrieben. Ohne diesen Schalter bricht der Lauf mit einer Meldung ab, die den Pfad nennt. Freigeben lässt sich nur ein Verzeichnis, das es schon gibt; auf einem neuen Rechner wird es deshalb einmal außerhalb der Sandbox angelegt (`mkdir -p ~/.cache/postfuchs`) oder ein Lauf außerhalb gestartet.

## Wackler in Firefox

Im November 2026 scheiterten Firefox-Tests gelegentlich mit „InvalidStateError: An attempt was made to use an object that is not, or is no longer, usable“, meist bei An- und Abmelden oder nach einem Neuladen.

**Ursache (belegt):** Nach jedem Laden meldet die Oberfläche ihren Service Worker an (für die Handy-App). Wird die Seite verlassen, bevor das fertig ist, bricht Firefox die Anmeldung mit diesem Fehler ab. Das schadet nichts, die nächste Seite meldet ihn wieder an. Das eingebaute Anmelde-Skript von vite-plugin-pwa hat den Fehler aber nicht abgefangen, deshalb erschien er als Browser-Fehler. Gegenproben mit 50 Wiederholungen je Test: mit gesperrtem Service Worker kein Fehler, mit eigener Anmeldung ohne Abfangen wieder 17 von 200 rot.

**Behebung:** Die Oberfläche meldet den Service Worker selbst an (`apps/web/src/lib/service-worker.ts`) und übergeht genau diesen Fehler; jeder andere bleibt sichtbar. Der Test `e2e/tests/service-worker.spec.ts` lädt die Seite in drei frischen Browser-Sitzungen schnell hintereinander neu und erkennt den Fehler wieder (Bruch-Probe: ohne Abfangen 20 von 20 Läufen in Firefox rot).

**Wettlauf im Test:** In `ablage.spec.ts` konnte nach „Filter zurücksetzen“ eine Zählprüfung noch die Liste der vorherigen Filter treffen. Die Tests warten jetzt nach dem Zurücksetzen, bis die ungefilterte Liste da ist. Allgemein: Nach einer Änderung auf einen Zustand warten, den nur das neue Ergebnis haben kann, nicht auf Zeit.

## Springende Hinweise, Filter-Kombinationen, Wiederholbarkeit

**Springende Seite (Fehler in der Oberfläche, belegt):** Über jeder Seite stehen die Hinweise „Probleme im Eingang“ und „Schlüssel fehlt“, jeder mit eigener Abfrage. Kam die Antwort für „Probleme im Eingang“ später, schob dieser Kasten den Link „Zu den Einstellungen“ nach unten (in der Nachstellung von 123 auf 294 Pixel am Rechner, von 231 auf 516 am Handy). Den Klick ins Leere selbst gab es in 240 nachgestellten Versuchen nicht, weil Playwright vor dem Klick prüft, ob noch das richtige Element unter dem Mauszeiger liegt; für Menschen ist die springende Seite aber genauso störend. Jetzt erscheinen beide Hinweise erst, wenn beide Antworten da sind, und zwar gemeinsam (`apps/web/src/components/status-banners.tsx`). Hängt eine Abfrage, erscheint nach spätestens drei Sekunden, was schon da ist. Der Test in `einstellungen.spec.ts` hält die Eingangs-Antwort zurück, bis die Seite mit den Schlüssel-Angaben gezeichnet ist, und zeichnet in jedem Bild die Position des Links auf.

**Filter-Kombinationen:** Ein Test, der zwei Filter zusammen prüft, braucht Testdaten, bei denen jeder Filter allein ein anderes Ergebnis liefert. Sonst bleibt er grün, wenn einer der Filter gar nicht wirkt. In `e2e/seed/ablage.mjs` gibt es deshalb zwei Bescheide (nur einer mit dem Schlagwort „Steuer“) und zwei unlesbare Briefe (2024 und 2025).

**Wiederholbarkeit:** Ein Test, der Daten ändert, muss bei einer Wiederholung (in der CI einmal) wieder von unveränderten Daten ausgehen. Der Korrektur-Test der Ablage bekommt deshalb je Ansicht und Lauf einen eigenen Brief (`correctionLetter` in `e2e/seed/ablage.mjs`) und prüft zuerst, dass dieser noch unverändert ist.

## Bildschirmfotos für die Projekt-Webseite

Mit `npm run site:shots` nimmst du alle acht Bildschirmfotos der Anwendung in beiden Sprachen neu auf. Die deutschen WebP-Dateien landen in `site/bilder/fotos/`, die englischen in `site/en/bilder/fotos/`. Sieh dir vor dem Einchecken jedes neue Bild an. Prüfe dabei auch die Sprache der Beispielbriefe und die Bildbeschreibungen auf der jeweiligen Seite.

Wie `npm run test:e2e` verwendet der Befehl `run-e2e.mjs` für die Platzvergabe und eigene Ports. Die Konfiguration `playwright.site.config.ts` startet pro Sprache einen eigenen Testserver mit erfundenen Briefen aus `e2e/seed/webseite.mjs`. Die Schritte in `e2e/webseite/bilder.shots.ts` laufen in Firefox ohne Fenster mit einem Worker, jeweils in Rechner- und Handybreite.

Zwei Dinge weichen dort bewusst von der echten Anwendung ab: Der Testserver hat keinen KI-Schlüssel, die Aufnahmen zeigen aber einen Haushalt mit Schlüssel, deshalb antwortet die Einstellungsabfrage dort mit einem eingetragenen Schlüssel. Und ein Browser ohne Fenster zeichnet das eingebettete PDF neben den Karten nicht; an seiner Stelle zeigt das Foto das Seitenbild desselben Briefs.

`e2e/tests/webseite.spec.ts` prüft in beiden Sprachen die Großansicht, die Rückkehr zur Leseposition und das Laden ausschließlich eigener Dateien. `scripts/site.test.ts` prüft ohne Browser unter anderem die Überschriftenfolge, Alternativtexte und die Zuordnung der Bilder zur Sprachfassung.
