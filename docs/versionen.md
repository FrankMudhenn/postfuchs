# PostFuchs aus einem fertigen Abbild installieren

Verwende diese Anleitung, wenn die [Freigabe auf GitHub](https://github.com/FrankMudhenn/postfuchs/releases) ein Abbild für deinen Rechner und dessen Prüfsumme nennt. Für den Bau aus dem Quelltext gibt es eine [eigene Anleitung](betrieb.md#einrichten-mit-docker).

## Erstinstallation

1. Prüfe die [Voraussetzungen](betrieb.md#was-du-brauchst). Folge den [Schritten 1 bis 3](betrieb.md#einrichten-mit-docker) für den Projektordner, die Einstellungen und die vier Datenordner. Wähle in Schritt 1 die Fassung aus der Freigabe und kehre nach Schritt 3 hierher zurück. Im Beispiel ist der Git-Tag `v1.0.0` und die Version des Abbilds `1.0.0`. Die Compose-Dateien der Fassung legen fest, wo deine Daten liegen.
2. Lade die angegebene Version aus der GitHub Container Registry und sieh dir die Prüfsumme an.

   ```sh
   docker pull ghcr.io/frankmudhenn/postfuchs:1.0.0
   docker image inspect ghcr.io/frankmudhenn/postfuchs:1.0.0 --format '{{range .RepoDigests}}{{println .}}{{end}}'
   ```

3. Vergleiche die ganze Zeile für `ghcr.io/frankmudhenn/postfuchs` mit der Angabe in der Freigabe. Fehlt sie oder weicht eine Stelle ab, brich ab. Die Zahl nach `sha256:` heißt Digest. Die lokale Image-ID ist ein anderer Wert. [GitHub erklärt den Bezug über den Digest](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry#pull-by-digest).
4. Trage den geprüften Digest mit allen 64 Zeichen in deiner lokalen Datei `.env` ein. Im einfachsten Fall brauchst du diese beiden Zeilen.

   ```text
   COMPOSE_FILE=docker-compose.yml:compose.image.yml
   POSTFUCHS_IMAGE=ghcr.io/frankmudhenn/postfuchs@sha256:<Digest aus der Freigabe>
   ```

   **Bei einer bestehenden Installation** behalte alle bisherigen Compose-Dateien. Fehlt die Zeile `COMPOSE_FILE`, prüfe vor dem Eintragen mit `ls *override*`, ob Compose bisher automatisch eine eigene Datei wie `docker-compose.override.yml` verwendet hat. Hänge ihren Namen mit einem Doppelpunkt an die gezeigte Zeile an. Sonst können sich deine Datenordner oder die freigegebenen Ports ändern. Gibt es die Zeile schon, füge nur `compose.image.yml` direkt hinter `docker-compose.yml` ein. Ist sie bereits enthalten, ändere nur `POSTFUCHS_IMAGE`.

5. Starte PostFuchs mit dem festgelegten Abbild. Die [Zusatzdatei](../compose.image.yml) entfernt die Bauanweisung aus der Compose-Konfiguration. Falls Compose den Eintrag `!reset` ablehnt, aktualisiere das Compose-Plugin.

   ```sh
   docker compose pull postfuchs
   docker compose up -d --no-build --pull never
   docker compose ps
   ```

6. Prüfe, ob der Dienst nach etwa einer Minute als `healthy` angezeigt wird. Folge ab [Schritt 5](betrieb.md#5-das-erste-konto-anlegen) der Betriebsanleitung. Vergleiche unter „Einstellungen“ → „Über PostFuchs“ die Version und den Quelltextlink mit der Freigabe. Richte eine [Sicherung](sicherung.md) ein, bevor du echte Briefe einliest.

## Update und Rückkehr

- Sichere zuerst den Datenbestand wie in Punkt 1 unter [Aktualisieren](betrieb.md#auf-eine-neue-fassung-aktualisieren) beschrieben. Hebe die Einstellungen getrennt auf. Notiere den Git-Stand mit `git log -1 --oneline` und halte fest, welche Compose-Dateien du verwendest. Nutzt du schon ein fertiges Abbild, notiere auch den bisherigen Digest. Lies die [Änderungsliste](../CHANGELOG.md) der neuen Version.
- Hole die Versionen mit `git fetch --tags` und wechsle auf den gewählten Git-Tag, zum Beispiel mit `git checkout v1.0.0`. Brich bei einem Fehler ab. Folge dann den [Schritten 2 bis 5 der Erstinstallation](#erstinstallation) mit der neuen Version und dem zugehörigen Digest. Das gilt auch beim Wechsel vom Selbstbau zum fertigen Abbild. Die Datenordner bleiben bestehen. Prüfe die Anmeldung, die Versionsanzeige, einen bekannten Brief und die Sicherung.
- Für den Rückweg halte den Dienst zunächst mit `docker compose stop` an. Bewahre den jetzigen Stand separat auf. Wechsle auf den früheren Git-Stand und stelle in `.env` die damaligen Einträge für `COMPOSE_FILE` und `POSTFUCHS_IMAGE` wieder her. Beim Rückweg zum Selbstbau muss `compose.image.yml` aus der Liste heraus, sonst wählt Compose weiter das fertige Abbild. Hattest du vorher keine Zeile für `POSTFUCHS_IMAGE` oder `COMPOSE_FILE`, entferne den jeweiligen Eintrag. Behalte die vor dem Update verwendeten Zusatzdateien für Altbestand, Sicherung und eigene Anpassungen.
- Fahre bei [Rückkehr zur älteren Fassung](betrieb.md#zurück-zu-einer-älteren-fassung) mit Schritt 3 fort. Wenn sich das Datenformat geändert hat, brauchst du die [Sicherung von vor dem Update](betrieb.md#wiederherstellen). Beim Zurückspielen gehen spätere Änderungen im wiederhergestellten Stand verloren.

## Eine Fassung zur Freigabe vorbereiten

`main` trägt während der Entwicklung eine Nummer wie `1.0.0-dev.0`. `node scripts/version.mjs` vergleicht die Versionen im Projekt, in den drei Paketen, in den lokalen Verweisen und im Lockfile. Mit `node scripts/version.mjs 1.0.0` lassen sich diese Angaben gemeinsam auf die nächste Fassung setzen. Der Befehl erzeugt weder einen Tag noch eine Veröffentlichung. Passe die festen Erwartungen in `apps/server/test/app.test.ts`, `e2e/tests/startseite.spec.ts` und `e2e/tests/einstellungen.spec.ts` an. Ergänze Datum, Änderungen und Hinweise zum Update in der Änderungsliste.

Der Prüflauf `docker` baut den Quellstand und prüft Hilfsprogramme, Lizenztext und Zuordnung zum Commit. In einer separaten Kopie baut er die jeweils andere Fassung mit oder ohne Entwicklungszusatz. Mit leeren Verzeichnissen richtet er auf dem Entwicklungsstand einen Testhaushalt ein, prüft die Anmeldung nach dem Neustart und kontrolliert die Übernahme in die Fassung ohne Entwicklungszusatz. Anschließend richtet er die Fassung ohne Entwicklungszusatz mit vier leeren Ordnern neu ein und prüft die Anmeldung nach dem Neustart. Die Probe hat keinen Netzzugang und keine freigegebenen Ports. Sie prüft den Wechsel des Abbilds mit demselben Quellstand. Für spätere Versionen kommt der Wechsel vom wirklich veröffentlichten Vorgänger hinzu.

### Vor der Veröffentlichung

- Prüfe den endgültigen Quellstand und die drei Pflichtprüfungen. Kontrolliere die Nummer noch einmal. Das Ergebnis des Prüflaufs liegt 14 Tage als `abbild-…` in GitHub Actions. Es enthält die lokale Image-ID und Architektur, die npm-Übersicht, die Debian-Pakete samt Quellpaketen und die Pfade der Copyright-Dateien. Gleiche die Angaben am tatsächlich zu verteilenden Abbild mit der [Lizenzübersicht](lizenzen.md) ab. Kläre offene Fragen zu Lizenztexten und zugehörigen Quellen vor der Weitergabe.
- Halte den vollständigen Quellstand einschließlich Bauanleitung und Lockfile zur selben Version bereit. Der reguläre Prüflauf bewahrt nur das Inventar auf. Ein neuer Bau kann durch Änderungen an Basisabbild und Systempaketen abweichen. Prüfe deshalb bei der späteren Freigabe das dafür gebaute Abbild mit `scripts/check-image.sh`, archiviere sein Inventar und veröffentliche genau dieses Abbild.
- Plane den Git-Tag, die Liste der Änderungen und das Abbild unter `ghcr.io/frankmudhenn/postfuchs` mit der festen Versionsnummer gemeinsam. Der reguläre Prüflauf hat keine Schreibrechte für die Registry und veröffentlicht nichts.
- Nach gesonderter Freigabe prüfe den öffentlichen Abruf ohne Anmeldung und den Digest der übertragenen Fassung. Gib in der Veröffentlichung Version, Architektur, vollständige Referenz mit `@sha256:`, Quellstand und Updatehinweise an. Prüfe den Abruf auf einem leeren Rechner. Setze für die weitere Entwicklung die nächste Nummer mit `-dev.0`.

### Installationsprobe nach dem Hochladen

1. Übernimm den Registry-Digest aus dem Ergebnis des genehmigten Uploads. Halte den vollständigen Quellstand und das Inventar genau dieses Abbilds fest. `source.txt` aus der CI nennt die lokale Image-ID und die Plattform des Testbaus. Den Registry-Digest liefert die Registry für das übertragene Manifest.
2. Verwende einen frischen Rechner der angegebenen Architektur mit leeren Datenordnern und ohne Registry-Anmeldung. Lade zunächst den Versionstag wie unter [Erstinstallation](#erstinstallation). Die angezeigte vollständige Referenz muss mit dem Upload-Ergebnis übereinstimmen. Ziehe anschließend dieselbe Referenz mit `docker pull ghcr.io/frankmudhenn/postfuchs@sha256:<Digest aus dem Upload>` direkt. Prüfe für dieses Abbild die Plattform und die Labels `org.opencontainers.image.version` und `org.opencontainers.image.revision` gegen Version und Quellstand der geplanten Freigabe.
3. Starte die frische Installation mit dem geprüften Digest nach den Schritten 4 bis 6. Prüfe `healthy`, lege mit erfundenen Daten das erste Konto an und vergleiche Version und Quelltextlink in „Über PostFuchs“. Starte den Dienst mit `docker compose restart postfuchs` neu und melde dich mit demselben Konto wieder an.
4. Übernimm Freigabedatum, geprüfte Plattform, vollständige Abbildreferenz samt Registry-Digest, Link zum Quellstand und Ergebnis der Installationsprobe in die GitHub-Veröffentlichung. Kopiere die deutschen und englischen Versionshinweise aus der Änderungsliste dorthin. Ersetze in beiden Sprachen den relativen Pfad `docs/versionen.md` durch die Adresse der freigegebenen Fassung, für 1.0.0 also `https://github.com/FrankMudhenn/postfuchs/blob/v1.0.0/docs/versionen.md`. Behalte die Sprungziele `#erstinstallation` und `#update-und-rückkehr` bei.
