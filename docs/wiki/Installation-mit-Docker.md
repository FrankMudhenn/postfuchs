[Inhalt](Home.md) · [English](Installing-with-Docker.md)

# PostFuchs mit Docker installieren

Für eine **neue Installation** brauchst du einen Linux-Rechner im Heimnetz, Git und Docker mit dem Compose-Plugin. Lass die Ports im Router geschlossen. Läuft PostFuchs schon? Folge stattdessen der [Anleitung zum Aktualisieren](Aktualisieren.md).

## Projekt und Datenordner vorbereiten

Wähle eine [Freigabe auf GitHub](https://github.com/FrankMudhenn/postfuchs/releases). Das Beispiel verwendet `v1.0.0`. Bei einer anderen Version ersetze sowohl den Git-Tag mit `v` als auch die Abbildversion ohne `v`. Führe die Befehle auf dem Server einzeln aus. Brich bei einem Fehler ab.

```sh
git clone https://github.com/FrankMudhenn/postfuchs.git
cd postfuchs
git checkout v1.0.0
```

Bleib für alle weiteren Befehle im Ordner `postfuchs`. Lege die Einstellungen und die vier leeren Datenordner an. Unter `postfuchs-daten` liegen später deine Briefe und die Datenbank.

```sh
cp .env.example .env
mkdir -p postfuchs-daten/scan postfuchs-daten/scan-privat postfuchs-daten/archiv postfuchs-daten/db
sudo chown 1000:1000 postfuchs-daten/scan postfuchs-daten/scan-privat postfuchs-daten/archiv postfuchs-daten/db
ls -ln postfuchs-daten
```

Prüfe, dass bei allen vier Ordnern `1000 1000` steht. Wähle jetzt **einen** der beiden Startwege. Wenn du eine [Sicherung zurückspielst](Sicherung.md), lass PostFuchs bis nach der Wiederherstellung gestoppt.

## Fertiges Abbild

Das Abbild für 1.0.0 ist für Linux auf x86-64 (`linux/amd64`) ausgelegt. Prüfe bei anderen Versionen die Plattform in der Freigabe.

```sh
docker pull ghcr.io/frankmudhenn/postfuchs:1.0.0
docker image inspect ghcr.io/frankmudhenn/postfuchs:1.0.0 --format '{{range .RepoDigests}}{{println .}}{{end}}'
```

Vergleiche die ganze Zeile für `ghcr.io/frankmudhenn/postfuchs` mit der Abbildreferenz in der Freigabe. Fehlt sie oder weicht sie ab, brich ab. Übernimm diese beiden Zeilen in `.env`. Ersetze den Platzhalter in der zweiten Zeile durch die vollständige geprüfte Referenz einschließlich `ghcr.io/frankmudhenn/postfuchs@sha256:` und aller 64 Zeichen.

```text
COMPOSE_FILE=docker-compose.yml:compose.image.yml
POSTFUCHS_IMAGE=<vollständige geprüfte Referenz>
```

```sh
docker compose pull postfuchs
docker compose up -d --no-build --pull never
```

## Selbst aus dem Quelltext bauen

Lass die Einstellungen für das fertige Abbild weg. Starte PostFuchs mit `docker compose up -d --build`. Der erste Bau kann mehrere Minuten dauern.

## Start prüfen

Prüfe mit `docker compose ps`, ob beim Dienst `postfuchs` nach etwa einer Minute **healthy** steht. Fehlt ein Ordner oder startet der Dienst immer wieder neu, prüfe die vier Ordner und ihre Rechte. Halte den Einrichtungscode und das Serverprotokoll für dich.

[Lege sofort das erste Konto an](Erste-Schritte.md). Öffne dazu direkt am Server `http://localhost:3000`. Für die Anmeldung von einem anderen Gerät aus richte zuerst [HTTPS im Heimnetz](HTTPS-im-Heimnetz.md) ein.

## Installation mit KI-Hilfe

Gib deinem Assistenten die [deutsche Kurzfassung](https://github.com/FrankMudhenn/postfuchs/blob/main/llms.txt) und diesen Auftrag.

> Hilf mir, PostFuchs nach der Anleitung im Handbuch unter `https://github.com/FrankMudhenn/postfuchs/wiki/Installation-mit-Docker` zu installieren. Frag zuerst nach meinem Betriebssystem und ob Docker und Git schon installiert sind. Erkläre mir jeweils einen Schritt und das erwartete Ergebnis. Warte dann auf meine Rückmeldung. Ich trage Passwörter, Schlüssel und Einrichtungscode selbst ein. Frage nie danach oder nach vollständigen Protokollen. Gib keine Ports im Internet frei. Lösche oder überschreibe keine Daten.

---

[Inhalt](Home.md) · [Das erste Konto anlegen](Erste-Schritte.md)
