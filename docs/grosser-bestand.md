# Großer erfundener Bestand

Mit dem Befehl legst du mehrere Jahre Briefpost zum Ausprobieren von PostFuchs an. Die Briefe, Absender, Kontodaten und Zahlungen sind erfunden. Du kannst zum Beispiel nach „Jahresabrechnung Strom“ suchen, eine Mahnkette ansehen oder in offenen Rechnungen und Verträgen stöbern.

## Bestand erzeugen

Wähle einen Ordner, der noch fehlt oder leer ist. Gib danach das Passwort für das neue Konto ein. Das Terminal zeigt die Eingabe nicht an. Für einen unbeaufsichtigten Lauf kannst du das Passwort über `POSTFUCHS_BESTAND_PASSWORT` übergeben.

```sh
npm run bestand:erzeugen -- --ziel "$PWD/beispielbestand" --briefe 300 --absender 40 --zahlungen 150 --vertraege 20
```

| Option | Vorgabe | Bedeutung |
| --- | --- | --- |
| `--ziel` | Pflicht | Ordner für den Bestand |
| `--briefe` | 3000 | Zahl der Briefe |
| `--absender` | 300 | Gewünschte Zahl der Absender |
| `--jahre` | 5 | Zeitraum in Jahren |
| `--zahlungen` | 1500 | Gewünschte Zahl der Briefe mit einer Zahlung |
| `--vertraege` | 200 | Gewünschte Zahl der Verträge |
| `--seed` | 223 | Zahl von 0 bis 4294967295 für einen wiederholbaren Bestand mit denselben Optionen |
| `--bis` | heute in Europe/Berlin | Letzter Tag im Format JJJJ-MM-TT |
| `--benutzer` | probe | Name des Kontos |

Mit `--vertraege 0` enthält der Bestand keine Verträge. Ab 50 Briefen, vier Jahren und einem gewünschten Vertrag enthält er einen Beispielvertrag mit einer bevorstehenden Kündigungsfrist.

Reichen die Briefe für die gewünschte Zahl an Zahlungen oder Verträgen nicht aus, meldet der Befehl die mögliche Anzahl und bricht ab, bevor er etwas im Ziel anlegt. Briefe, die später im Papierkorb liegen, zählen dabei mit.

Zum Erzeugen brauchst du `pdfinfo`, `pdftotext` und `pdftoppm`. Laufzeit und Größe siehe Ausgabe.

## Messen

Schließe PostFuchs für diesen Bestand und wähle eine neue Berichtsdatei außerhalb des Bestands. Setze `TMPDIR` auf ein vorhandenes absolutes Verzeichnis außerhalb des Bestands. Plane dort Platz für die Arbeitskopie, die Sicherung und die Wiederherstellung ein. Für die Anmeldung setzt das Werkzeug ein zufälliges Passwort in der Kopie. Nach der Messung oder einem Abbruch löscht es die Kopie.

```sh
npm run bestand:messen -- --bestand "$PWD/beispielbestand" --bericht "$PWD/messung.json"
```

Jede API-Anfrage läuft einmal zum Aufwärmen und danach siebenmal. Mit `--wiederholungen` änderst du die Zahl der Messungen. `--teile api,plaene,start,takt,sicherung` wählt die Teile aus, standardmäßig laufen alle. `plaene` führt die API-Messung mit SQL-Zeitmessung durch. Der JSON-Bericht enthält Zeiten, Antwortgrößen, Listenlängen und die SQL-Anweisungen jeder Anfrage mit Dauer sowie Typ und Länge der Parameter. Einen Abfrageplan (`EXPLAIN QUERY PLAN`) enthält er für die 30 SQL-Anweisungen mit der größten Gesamtdauer und für jede Ausführung über 5 ms, nicht für jede Anweisung. `start` misst dreimal den Aufbau des Servers bis zur Bereitschaft (Datenbank, Routen, Prüfungen beim Start) und einmal alle Migrationen auf einer leeren Datenbank. Der Server lauscht dabei nicht; was erst danach anläuft (Eingang, Sicherung, Kalender), ist in dieser Zeit nicht enthalten. Deren einzelne Durchgänge misst `takt`. Das Terminal zeigt einen kurzen Überblick.

Beim ersten Serverstart erhält die Messkopie ihre Abfragestatistik, daher enthält der erste Aufbau des Servers die einmalige Analyse.

Die Uhr steht beim Messen auf 18:00 Uhr UTC am Endtag des Bestands. Bei älteren Beständen ohne `db/bestand.json` leitet das Werkzeug den Tag aus dem jüngsten Eingang oder Papierkorbeintrag ab. Hat der Bestand weniger als drei Ablageseiten, liefern die Abfragen für Seite 2 und 3 die letzte Seite. Beide Messbefehle entfernen die KI-Schlüssel und schalten Sicherung und Kalender in der Kopie aus. Der Messteil `sicherung` richtet dafür eine lokale Ordnersicherung ein. Liegen Kopie und Sicherungsziel auf demselben Laufwerk, ist für die Messung dieses Laufwerk als Ziel zulässig.

## Im Browser messen

Baue Server und Oberfläche zuerst mit `npm run build`. Setze `TMPDIR` auf ein vorhandenes absolutes Verzeichnis mit Platz für die Arbeitskopie und das Chromium-Profil. Der Befehl braucht Chromium für Playwright und läuft ohne Fenster. Schließe PostFuchs für den Quellbestand und wähle eine neue Berichtsdatei außerhalb des Bestands.

```sh
npm run bestand:browser -- --bestand "$PWD/beispielbestand" --bericht "$PWD/browser-messung.json"
```

Der Bericht enthält je drei Seitenmessungen nach einem Aufwärmlauf für Rechner und Handy. Die API-Größe zählt die gelesenen Antwortinhalte bis zu einer Ruhephase von 500 ms ohne API-Aktivität. Für die Ablage stehen die Scrolldauer und die Bildrate der ersten Seite sowie die Zeiten zum Blättern auf Seite 2, Seite 3 und die letzte Seite im Bericht. Der Absenderfilter der Ablage zeigt erst bei der Suche Treffer. Bei der nativen Absender-Auswahl unter „Zu erledigen“ erfasst der Bericht die Klickdauer. Die Produktionsfassung verwendet die laufende Uhr. Bei älteren Beständen kann der Server beim Start abgelaufene Papierkorbeinträge in der Arbeitskopie entfernen.

Mit `POSTFUCHS_MESSUNG_DETAILS=1` zeigt die Fehlerausgabe zusätzlich Playwright-Locator-Texte an. Das Passwort der Messung wird dabei durch `***` ersetzt.

## Lokal öffnen

Baue PostFuchs mit `npm run build`. Setze die vier Ordner für den Start und melde dich mit dem gewählten Konto an.

```sh
bestand="$PWD/beispielbestand"
POSTFUCHS_SCAN_DIR="$bestand/scan" \
POSTFUCHS_SCAN_PRIVATE_DIR="$bestand/scan-privat" \
POSTFUCHS_ARCHIVE_DIR="$bestand/archiv" \
POSTFUCHS_DATA_DIR="$bestand/db" \
npm start
```

## Im Docker-Abbild öffnen

Binde den gesamten Zielordner als `/data` ein. Der Zielordner und alles darin müssen dem Benutzer `node` mit der Benutzer-ID 1000 gehören. Ersetze `postfuchs:lokal` durch den Namen deines PostFuchs-Abbilds.

```sh
docker run --mount "type=bind,source=$PWD/beispielbestand,target=/data" \
  -p 127.0.0.1:3000:3000 postfuchs:lokal
```

Die automatische Analyse ist ausgeschaltet und im Bestand ist kein Schlüssel hinterlegt. Wenn du einen Schlüssel hinterlegst und die automatische Analyse einschaltest, gehen die wartenden Briefe an den Anbieter und können dort Kosten verursachen.
