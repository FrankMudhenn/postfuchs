# PostFuchs selbst betreiben

Diese Anleitung führt dich Schritt für Schritt durch Installation, erste Einrichtung, Sicherung, Update und Wiederherstellen. Jeder Schritt sagt, woran du erkennst, dass er geklappt hat. Lässt du dir von einem KI-Assistenten helfen, gib ihm zuerst [Installation mit KI-Hilfe](installation-mit-ki.md).

## Bevor du anfängst

### Was du brauchst

- **Einen Server im Heimnetz, der immer läuft**, mit Linux (zum Beispiel Debian oder Ubuntu), Docker mit Docker Compose (Befehl `docker compose`) und `git`. Gebaut und getestet wird PostFuchs auf 64-Bit-PCs (x86-64). Auf anderen Rechnern, etwa mit ARM, ist es nicht erprobt.
- **Platz und Zeit für die Texterkennung.** Sie läuft auf deinem Server und darf je Brief bis zu 15 Minuten rechnen. Auf einem langsamen Rechner dauert das spürbar länger. Das ist normal. Beim Anmelden braucht jede Passwortprüfung kurz etwa 64 MB Arbeitsspeicher. Einen gemessenen Mindestwert für Arbeitsspeicher und Prozessor gibt es nicht. Bei weniger als 5 GB freiem Platz warnt PostFuchs. Bei weniger als 1 GB nimmt es auf dieser Platte keine neuen Briefe mehr an. [Speicherplatz](sicherung.md#speicherplatz)
- **Einen KI-Schlüssel** von Anthropic oder OpenAI. Du bekommst ihn mit einem Konto beim Anbieter: bei Anthropic in der Console (console.anthropic.com) unter „API Keys“, bei OpenAI auf platform.openai.com unter „API keys“. Dort hinterlegst du auch Guthaben oder ein Zahlungsmittel. Der Anbieter berechnet jede Auswertung. Den Schlüssel trägst du später in der Oberfläche ein, nicht in einer Datei.
- **Bei Bedarf einen Netzwerk-Scanner**, der per SFTP senden kann. SFTP überträgt Dateien verschlüsselt. Ohne Scanner lädst du PDFs und Handy-Fotos in der Oberfläche hoch.
- **Für die Sicherung ein NAS**, also einen Speicher im Heimnetz. Eine Platte im Server selbst, auch eine USB-Platte, geht als Sicherungsziel nicht. [Sicherung](sicherung.md) Ohne NAS sichert PostFuchs nicht selbst. Dann bleibt vor jedem Update nur eine [Kopie von Hand](#kopie-von-hand-ohne-nas). Sie liegt auf demselben Server und schützt nicht vor einem Plattenschaden.

So prüfst du die Voraussetzungen auf dem Server:

```sh
docker compose version
git --version
docker info
```

Die ersten beiden Befehle zeigen je eine Versionsnummer. `docker info` zeigt eine längere Ausgabe ohne Fehlermeldung. Meldet `docker info` „permission denied“, setze vor jeden `docker`-Befehl in dieser Anleitung `sudo`. Alternativ nimmst du dein Konto in die Gruppe `docker` auf (`sudo usermod -aG docker $USER`, danach ab- und wieder anmelden). Wer in dieser Gruppe ist, hat auf dem Server dieselbe Macht wie der Administrator.

Fehlt Docker, installiere es nach der Anleitung von Docker unter docs.docker.com/engine/install für deine Linux-Verteilung. Sie bringt das Compose-Plugin mit; das Paket `docker.io` aus Debian enthält `docker compose` nicht immer. Auf Debian und Ubuntu kommt git mit `sudo apt install git`. Gibt es auf deinem Server kein `sudo`, melde dich mit `su -` als Administrator an und lass `sudo` vor den Befehlen weg.

Auf anderen Rechnern als 64-Bit-PCs, etwa mit ARM, kann PostFuchs laufen, ist aber nicht erprobt. Tritt dort ein Fehler beim Bau oder Start auf, ist das kein Fehler deiner Einrichtung.

### Was du vorher entscheidest

1. **Feste Adresse des Servers im Heimnetz.** Gib dem Server im Router eine feste Adresse, damit Scanner und Geräte ihn immer finden. In dieser Anleitung steht dafür `192.0.2.20`; setze deine eigene ein.
2. **Wie du PostFuchs öffnest.**
   - Nur am Server selbst oder über einen SSH-Tunnel: Es ist nichts weiter einzurichten.
   - Von Handy und anderen Geräten im Heimnetz: Dafür richtest du HTTPS mit einem Vorschalt-Dienst ein (Schritt 6). Ohne HTTPS kann jemand im Netz Passwort und KI-Schlüssel mitlesen. Als App installieren lässt sich PostFuchs am Handy nur über HTTPS.
   - Aus dem Internet: Das ist nicht vorgesehen. Gib keinen Port des Servers im Router nach außen frei, weder 3000 und 2222 noch einen geänderten Port noch 80 und 443 des Vorschalt-Diensts. Für unterwegs nimm ein VPN ins Heimnetz.
3. **Wie Briefe ankommen:** über den eingebauten Scanner-Empfang (empfohlen), über Hochladen in der Oberfläche, oder über einen Ordner, in den ein anderes Gerät schreibt. [Scanner einrichten](scanner-einrichten.md)
4. **Wohin gesichert wird:** Am einfachsten ist eine Windows-Freigabe (SMB) auf dem NAS. [Fünf Wege zum NAS](sicherung.md#fünf-wege-zum-nas)
5. **Welcher KI-Anbieter:** Anthropic oder OpenAI. Briefe aus dem Eingang „privat“ gehen an keinen.

### Was nie in eine Sicherung kommt

PostFuchs sichert Archiv und Datenbank. Die Geheimnis-Dateien im Datenordner (`postfuchs-daten/db`) sichert es absichtlich nicht: `session-secret`, `ai-key-secret`, `backup-key-secret`, `calendar-key-secret`, `sftp-host-ed25519` und `sftp-host-rsa`. So verrät eine Sicherung keine Zugangsdaten. Auch `.env` und `docker-compose.yml` sind nicht in der Sicherung. Heb dir außerhalb des Servers (etwa in deinem Passwortmanager) eine Kopie davon auf, wenn du etwas geändert hast. Notiere dort auch die Angaben zur Sicherung: Adresse des NAS, Name der Freigabe, Unterordner und Benutzer. Sie liegen zwar in der gesicherten Datenbank, aber für den Befehl zum Wiederherstellen brauchst du sie vorher.

So richtest du PostFuchs nach dem Wiederherstellen wieder ein.

- Alle melden sich neu an.
- Trag den KI-Schlüssel unter „Einstellungen“ → „KI-Anbieter“ neu ein.
- Die tägliche Sicherung ist ausgeschaltet. Prüfe den eingebundenen Ordner oder trag bei SFTP, Windows-Freigabe (SMB), WebDAV oder FTP das NAS-Passwort neu ein. Eine Übertragung ohne Verschlüsselung braucht erneut deine ausdrückliche Zustimmung. Schalte danach unter „Einstellungen“ → „Speicher und Sicherung“ die „Tägliche Sicherung“ wieder ein.
- Falls du einen Kalender eingerichtet hast, trag unter „Einstellungen“ → „Kalender“ sein Passwort neu ein.
- Übernimm am Scanner den neuen Serverschlüssel von der Seite „Scanner“.

Konten und Passwörter, Briefe, Zahlungen, Verträge, Scanner-Konten und die übrigen Einstellungen kommen mit der Sicherung zurück. Mehr unter [Was nicht gesichert wird](sicherung.md#was-nicht-gesichert-wird).

## Einrichten mit Docker

Die Schritte 1 bis 3 gelten für beide Installationswege. Bei einer Erstinstallation mit dem fertigen Abbild fahre danach mit [Abbild und Prüfsumme](versionen.md#erstinstallation) ab Punkt 2 fort. Für den Bau aus dem Quelltext geht es hier mit Schritt 4 weiter.

Alle Befehle laufen in einem Terminal auf dem Server.

### 1. PostFuchs holen

Hol den Projektordner auf deinen Server. Er enthält die Compose-Dateien für beide Installationswege.

```sh
cd ~
git clone https://github.com/FrankMudhenn/postfuchs.git
cd postfuchs
```

Alle weiteren Befehle führst du in diesem Ordner `postfuchs` aus. Hier legst du in Schritt 3 auch die Daten an (`postfuchs-daten/`). **Lösche oder verschiebe diesen Ordner nie**, ohne vorher eine Sicherung zu haben: Er enthält dann alle deine Briefe.

**Version:** Für den Betrieb nimmst du die neueste Version, wie sie auf der Projektseite unter „Releases“ steht (zum Beispiel `v1.0.0`), und wechselst mit `git checkout <Version>` auf sie. Docker baut immer genau den Stand, der gerade in deinem Ordner liegt. Steht unter „Releases“ noch keine Version, nutzt du den Entwicklungsstand, den `git clone` geholt hat. Er ist für den Alltag mit wichtigen Unterlagen noch nicht freigegeben.

**Geklappt, wenn** `git log -1 --oneline` eine Zeile mit einer Kennung und einem Text zeigt.

### 2. Einstellungen anlegen

```sh
cp .env.example .env
```

Meist musst du in `.env` nichts ändern. Die Kommentare in `.env.example` erklären jede Einstellung. Für den Anfang wichtig sein können nur:

- `POSTFUCHS_TIME_ZONE`: Ohne Eintrag zählt PostFuchs Tage und Fristen in `Europe/Berlin`.
- `POSTFUCHS_WEB_PUBLISH` und `POSTFUCHS_SFTP_PUBLISH`: Ports und Adresse auf dem Server. Ohne Eintrag gelten 3000 für die Oberfläche und 2222 für den Scanner-Empfang.

Den KI-Schlüssel trägst du später in der Oberfläche ein; dort liegt er verschlüsselt. `ANTHROPIC_API_KEY` in `.env` ist nur ein Ausweichweg für die Entwicklung.

Wählst du einen anderen Port, änderst du nur den Port auf dem Server. Im Container bleiben es immer 3000 und 2222, und die Seite „Scanner“ zeigt weiter 2222. Deinen Port setzt du überall dort ein, wo du den Server von außen ansprichst: im Browser (`http://localhost:8080`), beim SSH-Tunnel (`ssh -L 3000:localhost:8080 …`, dann auf deinem Rechner weiter `http://localhost:3000`), in `POSTFUCHS_WEB_PUBLISH=127.0.0.1:8080`, als Ziel des Vorschalt-Diensts (`127.0.0.1:8080`) und am Scanner (dein Wert aus `POSTFUCHS_SFTP_PUBLISH`).

**Geklappt, wenn** `ls -a` die Datei `.env` zeigt.

### 3. Ordner anlegen

PostFuchs läuft im Container unter dem Konto mit der Nummer 1000. Die vier Ordner müssen diesem Konto gehören.

```sh
mkdir -p postfuchs-daten/scan postfuchs-daten/scan-privat postfuchs-daten/archiv postfuchs-daten/db
sudo chown 1000:1000 postfuchs-daten/scan postfuchs-daten/scan-privat postfuchs-daten/archiv postfuchs-daten/db
```

**Geklappt, wenn** `ls -ln postfuchs-daten` bei allen vier Ordnern `1000 1000` zeigt.

Andere Orte für diese vier Ordner richtest du in `docker-compose.yml` ein; die Kommentare dort sagen, wie. Nur dafür änderst du diese Datei. Den freiwilligen Eingang „Altbestand“ und den Sicherungsordner auf dem Server schaltest du dagegen in `.env` ein, siehe [Freiwillige Ordner](#freiwillige-ordner-altbestand-und-sicherungsordner).

Fehlt ein Ordner, verweigert der Container den Start. Er legt fehlende Ordner absichtlich nicht leer an. Nutzt du den eingebauten Scanner-Empfang, ist auf dem Server sonst nichts einzurichten. Legt ein Scanner oder ein anderes Konto selbst Dateien im Scan-Ordner ab, braucht es ein eigenes Konto mit einer anderen Nummer als 1000. Beachte dazu die Rechte für den Scan-Ordner unter [Scanner einrichten](scanner-einrichten.md). Ein Netzlaufwerk als Scan-Ordner geht nur mit festen Dateinummern und echten Benutzerrechten. Welche Freigaben das erfüllen und woran du eine ungeeignete erkennst, steht unter [Welche Scan-Ordner gehen](scanner-einrichten.md#welche-scan-ordner-gehen).

### Freiwillige Ordner: Altbestand und Sicherungsordner

Beides brauchst du nur, wenn du es nutzen willst. Du kannst es auch später einschalten.

- **Altbestand:** ein dritter Eingang für alte Briefe, die du nachträglich einscannst. Ihre Zahlungen gelten als erledigt.
- **Ordner auf dem Server:** einer der [fünf Wege zum NAS](sicherung.md#fünf-wege-zum-nas), bei dem du die Freigabe des NAS selbst auf dem Server einhängst. Die anderen vier Wege brauchen hier nichts.

1. **Ordner vorbereiten.** Für den Altbestand:

   ```sh
   mkdir -p postfuchs-daten/scan-altbestand
   sudo chown 1000:1000 postfuchs-daten/scan-altbestand
   ```

   Für den Sicherungsordner hängst du zuerst die Freigabe unter `/mnt/nas-sicherung` ein, wie unter [Freigabe einhängen](sicherung.md#freigabe-einhängen-für-ordner-auf-dem-server) beschrieben.
2. **In `.env` einschalten** (etwa mit `nano .env`). Prüfe vorher mit `ls *override*`, ob du eine eigene Zusatzdatei wie `docker-compose.override.yml` hast. Sie gilt nur weiter, wenn du sie mit einem Doppelpunkt hinten an die Zeile hängst; ohne sie startet PostFuchs womöglich mit anderen Ordnern. Steht in `.env` schon eine Zeile `COMPOSE_FILE`, ändere diese und lass nichts weg, was dort steht. Es gibt genau **eine** solche Zeile, passend zu dem, was du willst:

   ```
   COMPOSE_FILE=docker-compose.yml:compose.altbestand.yml
   COMPOSE_FILE=docker-compose.yml:compose.sicherung.yml
   COMPOSE_FILE=docker-compose.yml:compose.altbestand.yml:compose.sicherung.yml
   ```

   Die erste gilt für den Altbestand, die zweite für den Sicherungsordner, die dritte für beides. Stehen zwei solche Zeilen in der Datei, gilt nur die letzte.
3. **Nur bei anderem Ort:** Liegt der Ordner woanders, trage ihn zusätzlich ein, am besten mit vollem Pfad: `POSTFUCHS_LEGACY_HOST_FOLDER=/pfad/zu/scan-altbestand` oder `POSTFUCHS_BACKUP_HOST_FOLDER=/pfad/zur/freigabe`. Der Altbestand-Ordner muss ein eigener Ordner sein: Er liegt in keinem anderen Ordner von PostFuchs und enthält keinen. Lege ihn nie in `scan-privat`: Sonst gingen private Briefe an den KI-Anbieter.
4. **Übernehmen:** Bei einer laufenden Installation führst du `docker compose up -d` aus. Bei der Ersteinrichtung warte mit dem Start bis zum entsprechenden Schritt deiner Installationsanleitung. Beim Wiederherstellen starte erst nach dem Zurückspielen der Sicherung.

**Geklappt, wenn** bei laufendem PostFuchs dieser Befehl zu jedem Ordner im Container den Ordner auf dem Server zeigt:

```sh
docker inspect --format '{{range .Mounts}}{{println .Source "->" .Destination}}{{end}}' $(docker compose ps -q postfuchs)
```

Bei `/data/scan-altbestand` (Altbestand) und `/data/sicherung` (Sicherungsordner) muss links der Ordner stehen, den du meinst. Auch die anderen vier Zeilen müssen deine gewohnten Ordner nennen.

Die Zeile `COMPOSE_FILE` wirkt von jetzt an bei jedem `docker compose`-Befehl in diesem Ordner, auch beim Update und beim Wiederherstellen. Fehlt dann einer der eingeschalteten Ordner, verweigert Docker den Befehl. Die Dateien `compose.altbestand.yml` und `compose.sicherung.yml` änderst du nicht. Zum Ausschalten eines Ordners entfernst du nur den zugehörigen Dateinamen samt Doppelpunkt aus der Zeile. Behalte alle übrigen Dateien, auch `compose.image.yml`, wenn du das fertige Abbild verwendest. Bleibt allein `docker-compose.yml` übrig, kannst du die Zeile löschen. Führe anschließend `docker compose up -d` aus.

### 4. Starten

```sh
docker compose up -d --build
```

Der erste Bau dauert einige Minuten, auf einem langsamen Rechner länger. Danach läuft PostFuchs dauerhaft und startet nach einem Absturz oder einem Neustart des Servers von selbst wieder (sofern Docker beim Hochfahren startet), bis du es mit `docker compose stop` anhältst.

**Geklappt, wenn** `docker compose ps` nach etwa einer Minute beim Dienst `postfuchs` „(healthy)“ zeigt. „healthy“ heißt: Die Oberfläche antwortet und die Datenbank ist in Ordnung.

**Wenn nicht:**

| Was du siehst | Ursache | Abhilfe |
|---|---|---|
| Docker meldet beim Start, dass ein „bind source path“ nicht existiert. | Ein Ordner aus Schritt 3 fehlt. | Schritt 3 im Ordner `postfuchs` wiederholen, dann `docker compose up -d`. |
| `docker compose ps` zeigt „Restarting“. In `docker compose logs postfuchs` steht „Ungültige PostFuchs-Konfiguration.“ und darunter, dass ein Ordner les- und beschreibbar sein muss. | Die Ordner gehören nicht dem Konto 1000. | Den `chown`-Befehl aus Schritt 3 ausführen, dann `docker compose restart postfuchs`. |
| Docker meldet, dass ein Port schon belegt ist („address already in use“ oder „port is already allocated“). | Ein anderes Programm nutzt Port 3000 oder 2222. | In `.env` einen anderen Port eintragen: für 3000 etwa `POSTFUCHS_WEB_PUBLISH=8080`, für 2222 etwa `POSTFUCHS_SFTP_PUBLISH=2022`, dann `docker compose up -d`. |
| `docker compose ps` zeigt nach einer Minute noch „(health: starting)“. | Ein langsamer Rechner braucht länger. | Zwei, drei Minuten warten und noch einmal nachsehen. Steht dann „(unhealthy)“ da, in `docker compose logs postfuchs` nachsehen. |
| Der Bau bricht mit einer Fehlermeldung ab. | Meist fehlt Platz auf der Platte oder die Internetverbindung. | Platz schaffen oder Verbindung prüfen, dann denselben Befehl noch einmal. |

Bei allem anderen hilft `docker compose logs postfuchs`. Dort stehen die Meldungen von PostFuchs. Willst du die Ausgabe jemandem zeigen oder in einen Chat kopieren, solange es noch kein Konto gibt, lass die Zeilen mit dem Einrichtungscode weg: `docker compose logs postfuchs | grep -v Einrichtungscode`.

### 5. Das erste Konto anlegen

Lege **sofort** das erste Konto an, bevor du die Adresse im Heimnetz weitergibst oder den Scanner einrichtest. Wer eine frische Installation zuerst mit dem Einrichtungscode öffnet, legt das erste Konto an.

1. **Einrichtungscode holen:**

   ```sh
   docker compose logs postfuchs | grep Einrichtungscode | tail -n 1
   ```

   Die Zeile lautet etwa `postfuchs-1  | PostFuchs-Einrichtungscode: …`. Der Code ist alles nach dem Doppelpunkt und dem Leerzeichen. Zeigt der Befehl nichts, warte, bis `docker compose ps` „(healthy)“ zeigt, und versuch es noch einmal. Der Code ist ein Geheimnis, bis das erste Konto existiert: Kopiere ihn nicht in einen Chat, und kopiere Ausgaben von `docker compose logs` bis dahin nur ohne diese Zeile. Solange es noch kein Konto gibt, erzeugt PostFuchs bei jedem Start einen neuen Code. Es gilt nur der zuletzt ausgegebene. Hast du `POSTFUCHS_SETUP_CODE` in `.env` selbst gesetzt, steht dort keine solche Zeile; dann gilt dein Wert. Ein selbst gesetzter Code braucht 24 bis 128 Zeichen ohne Leerzeichen. Meist ist es einfacher, den erzeugten Code zu nehmen.

2. **PostFuchs öffnen**, am besten so, dass Code und Passwort nicht lesbar durchs Heimnetz gehen. Hast du in Schritt 2 mit `POSTFUCHS_WEB_PUBLISH` einen anderen Port gewählt, steht in den Befehlen unten auf dem Server dein Port statt 3000 (siehe Schritt 2):
   - direkt am Server unter `http://localhost:3000`, oder
   - von deinem Rechner über einen SSH-Tunnel (dafür brauchst du ein Konto auf dem Server, mit dem du dich per SSH anmelden kannst): `ssh -L 3000:localhost:3000 <benutzer>@192.0.2.20`, dann auf deinem Rechner `http://localhost:3000`. Der Befehl `ssh` ist unter Linux, macOS und aktuellen Fassungen von Windows eingebaut.

   Nimmst du doch `http://192.0.2.20:3000`, ändere das Passwort unter „Konten“, sobald HTTPS läuft.

3. **Formular „Erstes Konto anlegen“ ausfüllen:**
   - Benutzername: 3 bis 32 Zeichen, nur Buchstaben A–Z, Ziffern, Punkt, Unterstrich und Bindestrich.
   - Passwort: mindestens 10 Zeichen. Dazu noch einmal unter „Passwort wiederholen“.
   - Anzeigename: freiwillig.
   - Einrichtungscode: der Code aus Punkt 1.

   Klick auf „Konto anlegen“.

**Geklappt, wenn** du danach angemeldet bist und die Oberfläche von PostFuchs siehst. Hast du den Code selbst in `.env` gesetzt, entferne die Zeile jetzt und führe `docker compose up -d` aus.

**Wenn nicht:**

- „Der Einrichtungscode ist falsch …“: Hol den Code noch einmal mit dem Befehl aus Punkt 1. Nach einem Neustart gilt ein neuer.
- Statt „Erstes Konto anlegen“ steht „Bei PostFuchs anmelden“ da, obwohl du noch kein Konto angelegt hast: Dann hat jemand mit dem Einrichtungscode das erste Konto angelegt, also jemand, der die Ausgaben des Servers lesen konnte. Halte PostFuchs mit `docker compose stop` an. Zeigt `sudo ls -A postfuchs-daten/archiv` nichts an, liegen noch keine Briefe darin. Nur dann ist der Weg zurück eine leere Datenbank: `sudo find postfuchs-daten/db -mindepth 1 -delete` und danach `docker compose up -d`. Das löscht alle Konten und Einstellungen. Mach das nie bei einer Installation mit Briefen.

Weitere Konten legst du danach unter „Konten“ an. Alle Konten sehen alle Briefe.

### 6. HTTPS für andere Geräte

Richte HTTPS ein, bevor du von einem anderen Gerät aus Passwörter oder den KI-Schlüssel eingibst. Öffnest du PostFuchs nur am Server oder über den SSH-Tunnel, kannst du diesen Schritt auslassen.

Ein Vorschalt-Dienst nimmt die Anfragen deiner Geräte über HTTPS entgegen und leitet sie an PostFuchs weiter. Wie du ihn einrichtest und in PostFuchs einträgst (`POSTFUCHS_TRUSTED_PROXIES`), steht unter [Betrieb hinter einem Vorschalt-Dienst](betrieb-hinter-proxy.md).

- **Vorschalt-Dienst direkt auf demselben Server (nicht in einem Container).** Ohne weitere Einstellung ist Port 3000 auf allen Adressen des Servers erreichbar. Geräte im Heimnetz könnten den Vorschalt-Dienst dann umgehen. Öffne deshalb die Datei `.env` mit einem Texteditor (etwa `nano .env`) und füge diese Zeile hinzu:

  ```
  POSTFUCHS_WEB_PUBLISH=127.0.0.1:3000
  ```

  Speichere die Datei und führe `docker compose up -d` aus. Die Zeile nicht im Terminal eintippen: Dort gälte sie nur bis zum Schließen des Fensters. Danach erreichen Anfragen aus dem Heimnetz PostFuchs nur noch über den Vorschalt-Dienst; `http://192.0.2.20:3000` geht dann nicht mehr. Richte den Vorschalt-Dienst deshalb vorher ein. Er leitet an `127.0.0.1:3000` weiter, nicht an die Adresse des Servers im Heimnetz. Für Caddy steht die ganze Schrittfolge unter [Caddy auf demselben Server](betrieb-hinter-proxy.md#caddy-auf-demselben-server). Port 2222 bleibt für den Scanner erreichbar.
- **Vorschalt-Dienst in einem Container.** Er erreicht `127.0.0.1:3000` des Servers nicht. Verbinde ihn mit PostFuchs über ein gemeinsames Docker-Netz; wie das geht, steht in der Docker-Dokumentation. Das ist der Fall „dass nur der Vorschalt-Dienst den Port erreicht“ unter [PostFuchs einstellen](betrieb-hinter-proxy.md#postfuchs-einstellen).
- **Den Geräten das Zertifikat beibringen.** Stellt der Vorschalt-Dienst sein Zertifikat selbst aus, wie Caddy mit `tls internal`, kennen deine Geräte die ausstellende Stelle nicht und warnen. Richte ihr Stammzertifikat einmal auf jedem Gerät als vertrauenswürdig ein. Wo Caddy es ablegt und wie du es einrichtest, steht in der [Caddy-Dokumentation](https://caddyserver.com/docs/automatic-https#local-https).

**Geklappt, wenn** `https://<Name des Vorschalt-Diensts>` von einem anderen Gerät die Anmeldung von PostFuchs ohne Zertifikatswarnung zeigt. Sobald ein Vorschalt-Dienst eingetragen ist, verlangt PostFuchs standardmäßig HTTPS, auch direkt am Server.

### 7. KI-Schlüssel eintragen

1. Öffne „Einstellungen“ → „KI-Anbieter“: über HTTPS, oder am Server bzw. über den SSH-Tunnel, solange kein Vorschalt-Dienst eingetragen ist. Danach verlangt PostFuchs HTTPS, auch dort.
2. Wähle unter „Welcher Anbieter wertet die Briefe aus?“ Anthropic oder OpenAI.
3. Trag den Schlüssel in das Feld „Schlüssel“ ein und klick auf „Schlüssel speichern“. PostFuchs zeigt ihn danach nie wieder an, nur seine letzten Zeichen. Beim Modell passt die Vorgabe.
4. Klick auf „Verbindung prüfen“.

**Geklappt, wenn** dort „Verbindung erfolgreich: Der Schlüssel gilt, und das Modell … ist verfügbar.“ steht. Ob genug Guthaben da ist, zeigt erst die erste Auswertung. Meldet die Prüfung etwas anderes, sagt der Text, was zu tun ist, etwa „Der Anbieter hat den Schlüssel abgelehnt …“ (Schlüssel neu kopieren) oder „… das Guthaben aufgebraucht …“ (beim Anbieter Guthaben oder Zahlungsmittel hinterlegen).

### 8. Scanner anbinden

Wenn du einen Netzwerk-Scanner nutzt: Lege unter „Einstellungen“ → „Scanner“ ein Scanner-Konto an und trag am Scanner die Adresse des Servers (`192.0.2.20`), Port 2222, dieses Konto und den Zielordner ein. Die Seite „Scanner“ zeigt als Host-Adresse die Adresse, unter der du PostFuchs gerade geöffnet hast, und als Port immer den Port im Container (2222). Hast du PostFuchs über `localhost` oder einen Namen des Vorschalt-Diensts geöffnet oder `POSTFUCHS_SFTP_PUBLISH` geändert, gelten am Scanner stattdessen die Adresse des Servers im Heimnetz und dein Port. Das erzeugte Passwort des Scanner-Kontos trägst du selbst am Scanner ein; schreib es nicht in einen Chat. Die Schritte im Einzelnen, auch für den Eingang „privat“: [Scanner einrichten](scanner-einrichten.md).

**Geklappt, wenn** ein Testscan nach wenigen Sekunden in der Ablage erscheint.

Ohne Scanner lädst du Briefe in der Oberfläche hoch.

### 9. Sicherung einrichten

Richte die Sicherung ein, bevor du wichtige Briefe einscannst: „Einstellungen“ → „Speicher und Sicherung“. Dort wählst du einen der fünf Wege zum NAS und trägst die Zugangsdaten ein. [Sicherung](sicherung.md)

**Geklappt, wenn** nach „Jetzt sichern“ unter „Letzte erfolgreiche Sicherung“ der Zeitpunkt von eben steht und die Seite keine ausgelassenen Dateien und keine beschädigten Kopien meldet. Danach sichert PostFuchs jeden Tag zur eingestellten Stunde.

## Auf eine neue Fassung aktualisieren

Punkt 1 gilt für alle. Wenn du ein fertiges Abbild nutzt oder vom Selbstbau darauf wechselst, folge nach der Sicherung der Anleitung für [Update und Rückkehr](versionen.md#update-und-rückkehr).

1. **Erst sichern.** Ohne NAS: [Kopie von Hand](#kopie-von-hand-ohne-nas). Sonst wähle unter „Einstellungen“ → „Speicher und Sicherung“ den Knopf „Jetzt sichern“. Warte, bis unter „Letzte erfolgreiche Sicherung“ der Zeitpunkt von eben steht und die Seite keine ausgelassenen Dateien und keine beschädigten Kopien meldet. Dann hast du einen frischen Stand, mit dem du zurückkannst. Notiere Datum und Uhrzeit; daran erkennst du den Stand später in der Liste der Sicherungen. Die Liste nennt jeden Stand nach seinem Beginn in Weltzeit (UTC), die Seite zeigt das Ende in der Zeit des Servers. Eine volle Gewissheit ist das nicht: PostFuchs prüft bei jeder Sicherung nur einen Teil der Kopien auf dem NAS. Probier das Wiederherstellen deshalb ab und zu aus, etwa auf einem zweiten Rechner mit leeren Ordnern. Scheitert die Sicherung, kümmere dich zuerst darum und aktualisiere noch nicht.
2. **Neuen Stand holen.** Notiere zuerst die Ausgabe von `git log -1 --oneline`; mit der Kennung am Anfang kommst du zu diesem Stand zurück. Dann holst du im Ordner `postfuchs` neue Versionen mit `git fetch --tags`, wählst die neueste unter „Releases“, liest dort die Liste der Änderungen und wechselst mit `git checkout <Version>` auf sie. Gibt es noch keine Version, holst du den Entwicklungsstand mit `git checkout main` und `git pull`; steht danach „Already up to date“, gibt es nichts Neues.

   Meldet git, dass lokale Änderungen überschrieben würden, hast du eine eingecheckte Datei geändert, meist `docker-compose.yml`. Ports und Adresse gehören in `.env` (siehe Schritt 2). Standen dort der Altbestand-Ordner oder der Sicherungsordner, lies [Umstieg](#umstieg-altbestand-oder-sicherungsordner-stehen-in-docker-composeyml). Willst du deine Änderung behalten, lege sie mit `git stash` beiseite, hole den neuen Stand wie oben und spiel sie mit `git stash pop` zurück. Meldet `git stash pop` einen Konflikt, stehen in der Datei Zeilen mit `<<<<<<<`, `=======` und `>>>>>>>`. Behalte den neuen Teil, trag deine Änderung wieder ein und entferne diese Markierungen. Vergleiche nach dem Update auch `.env.example` mit deiner `.env`; neue Einstellungen stehen dort mit Erklärung.
3. **Bauen und starten:** `docker compose up -d --build`. Docker baut die neue Fassung, hält den alten Container an und startet den neuen. In dieser Zeit ist PostFuchs kurz nicht erreichbar.
4. **Prüfen:** `docker compose ps` zeigt bei PostFuchs nach etwa einer Minute „(healthy)“. Ob der Scanner-Empfang läuft, siehst du auf der Seite „Scanner“. Falls die Anzeige ausbleibt, sieh mit `docker compose logs postfuchs` in die Ausgaben von PostFuchs.

Beim ersten Start stellt PostFuchs die Datenbank in einem Schritt auf die neue Fassung um. Scheitert das, bleibt die Datenbank unverändert. PostFuchs startet dann nicht. Die Meldung steht im Log, also in der Ausgabe von PostFuchs.

Offene Seiten und die installierte App erkennen die neue Fassung. Meist laden sie sich selbst neu. Hast du gerade etwas eingetippt, eine Datei gewählt oder einen Dialog offen, oder klappt das Neuladen nicht, zeigen sie stattdessen einen Hinweis mit dem Knopf „Neu laden“.

Ein Archiv kann immer nur ein PostFuchs-Container gleichzeitig benutzen. Ein zweiter Container mit demselben Archiv startet nicht.

## Umstieg: Altbestand oder Sicherungsordner stehen in `docker-compose.yml`

Dieser Abschnitt gilt nur, wenn du die beiden Ordner früher selbst in `docker-compose.yml` eingetragen hast. Hast du die Datei nie geändert, ist nichts zu tun.

Beim Update bricht dann das Holen des neuen Stands ab: git meldet, dass deine Änderungen an `docker-compose.yml` überschrieben würden (englisch „Your local changes … would be overwritten“). **PostFuchs läuft dabei unverändert weiter**, in der alten Fassung und mit deinen Ordnern. Aktualisierst du mit einem eigenen Skript, erkennst du den Abbruch an dieser Meldung, am Fehlerstatus von `git pull` oder `git checkout` und daran, dass `git log -1 --oneline` noch die alte Kennung zeigt. Läuft das Skript trotzdem weiter, baut es nur den alten Stand noch einmal.

So stellst du auf `.env` um:

1. **Deine Änderungen ansehen und aufheben:** `git diff HEAD -- docker-compose.yml` zeigt deine Zeilen mit einem `+` am Anfang. Notiere die Pfade hinter `source:`. Hebe außerdem eine Kopie auf: `cp docker-compose.yml ../docker-compose.yml.vorher-$(date +%F-%H%M%S)`.
2. **Datei zurücksetzen:** `git checkout HEAD -- docker-compose.yml`. Das ändert nur diese Datei, nicht das laufende PostFuchs. Führe bis Punkt 4 kein `docker compose up` aus: Sonst startet PostFuchs ohne deine Änderungen.
3. **Neuen Stand holen**, wie unter [Auf eine neue Fassung aktualisieren](#auf-eine-neue-fassung-aktualisieren), Punkt 2.
4. **Ordner in `.env` eintragen**, wie unter [Freiwillige Ordner](#freiwillige-ordner-altbestand-und-sicherungsordner), Punkte 2 und 3. War dein Pfad ein anderer als `./postfuchs-daten/scan-altbestand` oder `/mnt/nas-sicherung`, trage ihn dort ein. Hattest du noch mehr geändert, etwa andere Orte für die vier Ordner, trage das **vor dem Start** wieder in `docker-compose.yml` ein. Sonst startet PostFuchs mit anderen, womöglich leeren Ordnern oder gar nicht.
5. **Bauen und starten:** `docker compose up -d --build`. Prüfe die Ordner wie unter [Freiwillige Ordner](#freiwillige-ordner-altbestand-und-sicherungsordner) bei „Geklappt, wenn“.

Du kannst deine Änderung auch behalten (mit `git stash` wie oben). Nimm dann nur diesen Weg und trage nicht zusätzlich `COMPOSE_FILE` ein: Die Angaben in den Zusatzdateien würden deine Pfade überstimmen.

## Kopie von Hand ohne NAS

Führe die Befehle im Ordner `postfuchs` aus. Du brauchst noch einmal so viel freien Platz, wie `postfuchs-daten` belegt.

```sh
docker compose stop && sudo cp -a postfuchs-daten ../postfuchs-daten-kopie-$(date +%F-%H%M%S)
```

**Geklappt, wenn** `cp` ohne Meldung endet und `sudo diff -rq postfuchs-daten ../postfuchs-daten-kopie-<Datum-Uhrzeit>` nichts ausgibt (`ls ..` zeigt den Namen). Meldet einer der Befehle etwas, etwa eine volle Platte, ist die Kopie unbrauchbar: Aktualisiere dann nicht.

Die Kopie liegt **neben** dem Ordner `postfuchs`, nicht darin, und trägt Datum und Uhrzeit im Namen. Sie enthält alle Briefe und die Geheimnis-Dateien; behandle sie wie die Daten selbst. Willst du danach nicht aktualisieren, startest du PostFuchs mit `docker compose up -d` wieder. Ordner, die du selbst an andere Orte gelegt hast, kopierst du zusätzlich. Alte Kopien löschst du selbst, wenn du sie nicht mehr brauchst.

## Wiederherstellen

Die genauen Befehle für jeden Sicherungsweg stehen unter [Wiederherstellen](sicherung.md#wiederherstellen). Der Ablauf ist immer derselbe:

1. **Auf einem neuen Server:** Folge den Schritten 1 bis 3 der Einrichtung. Starte PostFuchs erst nach der Wiederherstellung, sonst legt es eine leere Datenbank an. Hast du `.env` oder eine geänderte `docker-compose.yml` aufgehoben, lege deine Kopien jetzt in den Ordner `postfuchs`. Bereite auch die verwendeten [freiwilligen Ordner](#freiwillige-ordner-altbestand-und-sicherungsordner) vor. Beim Selbstbau führe `docker compose build` aus. Für ein fertiges Abbild prüfe zuerst die Version und den Digest nach den [Schritten 2 bis 4 der Abbildanleitung](versionen.md#erstinstallation) und lade es mit `docker compose pull postfuchs`. Schalte den alten Server ab, falls er noch läuft: Sichern zwei Installationen in denselben Ordner, nehmen sie sich gegenseitig Dateien weg. Hat der neue Server eine andere Adresse, trägst du sie danach am Scanner und beim Vorschalt-Dienst neu ein. **Auf dem bisherigen Server:** `docker compose stop`. Solange PostFuchs läuft, lehnt das Wiederherstellen ab.
2. **Stände ansehen:** den Befehl für deinen Weg mit `--liste` ausführen, etwa bei einer Windows-Freigabe:

   ```sh
   docker compose run --rm -it postfuchs node apps/server/dist/restore.js --smb //192.0.2.30/Sicherung --benutzer postfuchs --liste
   ```

   Das Passwort für das NAS fragt der Befehl selbst ab; die Eingabe bleibt unsichtbar.
3. **Wiederherstellen:** denselben Befehl ohne `--liste`. Ohne `--stand <Name>` nimmt PostFuchs den neuesten Stand. Auf dem bisherigen Server brauchst du zusätzlich `--ueberschreiben`; alles seit dieser Sicherung ist dann weg. Was dabei sonst noch passiert, steht unter [Was ein älterer Stand bedeutet](sicherung.md#was-ein-älterer-stand-bedeutet).
4. **Starten:** beim Selbstbau mit `docker compose up -d`, mit dem geprüften Abbild über `docker compose up -d --no-build --pull never`.
5. **Neu eingeben**, was nie in eine Sicherung kommt (siehe [oben](#was-nie-in-eine-sicherung-kommt)).

**Geklappt, wenn** du dich mit einem Konto aus der Sicherung anmelden kannst und die Ablage deine Briefe zeigt.

## Zurück zu einer älteren Fassung

Nicht jede neue Fassung stellt die Datenbank um. Probier es deshalb zuerst so:

1. Halte PostFuchs mit `docker compose stop` an.
2. Wechsle mit `git checkout <Version>` auf die ältere Fassung. Hast du vor dem Update den Entwicklungsstand genutzt, nimm die Kennung, die du mit `git log -1 --oneline` notiert hast: `git checkout <Kennung>`. Wenn du ein fertiges Abbild verwendest, stelle vor dem nächsten Compose-Befehl auch [die vorherige Abbildauswahl](versionen.md#update-und-rückkehr) wieder her.
3. **Nur wenn in `.env` eine Zeile `COMPOSE_FILE` steht:** Führe `ls compose.altbestand.yml` aus. Meldet der Befehl, dass es die Datei nicht gibt, kennt die ältere Fassung die Zusatzdateien nicht. Setze dann ein `#` vor die Zeile `COMPOSE_FILE`, sonst bricht jeder `docker compose`-Befehl ab. Die freiwilligen Ordner trägst du in dieser Fassung wie früher in `docker-compose.yml` ein (die Kommentare dort sagen, wie), sonst läuft sie ohne sie. Wechselst du später wieder auf die neue Fassung, setz die Datei mit `git checkout HEAD -- docker-compose.yml` zurück und entferne das `#`.
4. Beim Selbstbau starte mit `docker compose up -d --build`. Für ein fertiges Abbild lade zuerst die Fassung mit dem bisherigen Digest über `docker compose pull postfuchs`. Wenn das geklappt hat, starte mit `docker compose up -d --no-build --pull never`.

Startet sie, bist du fertig.

Bricht sie den Start mit der Meldung „… stammt wohl von einer neueren Fassung“ ab, hat die neuere Fassung die Datenbank schon umgestellt. Die Datenbank bleibt dabei unverändert. Dann brauchst du die Sicherung von vor dem Update.

1. Halte PostFuchs mit `docker compose stop` an.
2. Stelle die Sicherung von vor dem Update mit `--ueberschreiben` wieder her. Ohne `--stand` nähme PostFuchs den neuesten Stand, und der kann schon nach dem Update entstanden sein. Such deshalb mit `--liste` den Stand von vor dem Update heraus (Datum und Uhrzeit, die du notiert hast) und gib ihn mit `--stand <Name>` an. Alles, was du seit dieser Sicherung getan hast, ist dann weg. [Wiederherstellen](sicherung.md#wiederherstellen)
3. Starte PostFuchs wie in [Schritt 4 der Wiederherstellung](#wiederherstellen).

Solange du nichts wiederhergestellt hast, kannst du jederzeit die neuere Fassung wieder starten.

**Ohne NAS** nimmst du in diesem Fall statt der Sicherung deine [Kopie von Hand](#kopie-von-hand-ohne-nas) von vor dem Update. Alles seit der Kopie ist dann weg. Lege den jetzigen Datenordner beiseite und hol die Kopie zurück (setze den Namen deiner Kopie ein; `ls ..` zeigt ihn):

```sh
docker compose stop && sudo mv postfuchs-daten ../postfuchs-daten-kopie-neuer-stand && sudo cp -a ../postfuchs-daten-kopie-<Datum-Uhrzeit> postfuchs-daten
```

Hattest du Ordner an eigenen Orten, etwa die Datenbank, legst du auch deren Kopien an genau diese Orte zurück (den jetzigen Ordner vorher ebenso beiseite). Starte erst dann wie oben in Schritt 4.

## Passwort vergessen

1. Führe `docker compose exec postfuchs node apps/server/dist/reset-password.js <benutzername>` aus. Setze deinen Benutzernamen ein. Der Befehl erzeugt ein neues Passwort und zeigt es an. Er beendet alle Anmeldungen des Kontos und setzt den Zähler für Fehlversuche dieses Benutzernamens zurück.

   Ohne Docker führe zuerst `npm run build` aus und dann `npm run password:reset -- <benutzername>`.

2. Ist das Gesamtlimit für die Adresse deines Geräts erreicht, warte, bis die Sperre abläuft. Mit `docker compose restart postfuchs` kannst du PostFuchs auch neu starten. Die Zähler liegen nur im Arbeitsspeicher und werden beim Neustart zurückgesetzt.
3. Melde dich mit dem neuen Passwort an und ändere es unter „Konten“.

## Sicherheit im Heimnetz

PostFuchs ist für ein Heimnetz gebaut, in dem du den Geräten grundsätzlich vertraust.

### Wovor PostFuchs schützt

- Deine Briefe und Daten sind erst nach der Anmeldung sichtbar. PostFuchs lässt in 15 Minuten höchstens 50 Fehlversuche je Gerät und 10 je Gerät und Benutzername zu. Für den Scanner-Empfang gelten dieselben Grenzen, dazu höchstens 3 Passwortversuche je Verbindung.
- Der KI-Schlüssel und die Passwörter für NAS und Kalender liegen verschlüsselt in der Datenbank. Die Schlüssel zum Entschlüsseln liegen in eigenen Dateien im Datenordner und kommen nicht mit in die Sicherung.
- Briefe aus „privat“ gehen nie an einen KI-Anbieter.
- Dateien, die PostFuchs anlegt, kann nur das Konto von PostFuchs lesen.
- Ist ein Vorschalt-Dienst eingetragen, verlangt PostFuchs standardmäßig HTTPS.

### Wovor PostFuchs nicht schützt

- **Aussperren durch ein Gerät im selben Netz.** Ein Gerät im Heimnetz kann die Anmeldeversuche absichtlich aufbrauchen. Über IPv4 zählt PostFuchs jedes Gerät für sich. Über IPv6 zählt ein ganzes Teilnetz (`/64`) als ein Gerät. Das ist meist das ganze Heimnetz. Dann kommt über IPv6 niemand hinein, solange das Gerät weitermacht, und danach noch bis zu 15 Minuten. Ein Neustart von PostFuchs setzt die Zähler zurück. Hilft das nicht, such das Gerät und nimm es aus dem Netz. Fehlt der Vorschalt-Dienst in `POSTFUCHS_TRUSTED_PROXIES`, zählt PostFuchs alle Geräte dahinter als eines. [Betrieb hinter einem Vorschalt-Dienst](betrieb-hinter-proxy.md)
- **Belegen des Scanner-Empfangs.** Er nimmt höchstens 4 Verbindungen gleichzeitig an, davon höchstens 2 je Gerät. Ein Gerät im Netz kann den Empfang eine Zeit lang belegen. Der Scanner meldet dann einen Fehler.
- **Mitlesen ohne HTTPS.** Öffnest du PostFuchs von einem anderen Gerät über HTTP, können Passwort, Anmelde-Cookie und KI-Schlüssel im Netz mitgelesen werden. Das Anmelde-Cookie hält dich in der Oberfläche angemeldet.
- **Zugriff auf den Server und das NAS.** Briefe, Archiv und Datenbank liegen auf dem Server unverschlüsselt. Auch die Sicherung auf dem NAS ist unverschlüsselt. Wer den Server verwaltet oder den Sicherungsordner lesen kann, kann alle Briefe lesen.
- **Andere Konten.** Alle Konten sehen alle Briefe in derselben Ablage.

**PostFuchs gehört nicht ins Internet.** Gib weder Port 3000 noch Port 2222 im Router nach außen frei, auch nicht mit HTTPS. Für den Zugriff von unterwegs nutze ein VPN, also eine geschützte Verbindung ins Heimnetz.

Eine Sicherheitslücke gefunden? Siehe [SECURITY.md](../SECURITY.md).
