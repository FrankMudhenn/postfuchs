# Änderungen an PostFuchs

## 1.0.0

### Deutsch

PostFuchs nimmt gescannte Briefe per SFTP, aus einem Ordner oder als PDF- und Foto-Upload entgegen. Die Texterkennung läuft bei dir zu Hause. Für die Auswertung kannst du einen KI-Anbieter wählen. Briefe im privaten Eingang bleiben von dieser Auswertung ausgeschlossen. Alle Konten eines Haushalts teilen sich die Ablage.

Unter „Zu erledigen“ siehst du Zahlungen, Mahnungen und Aufgaben zusammen mit dem zugehörigen Brief. Änderungen an Zahlungsangaben kannst du vor der Übernahme prüfen. Nach einer Wiederherstellung erinnert dich PostFuchs daran, die regelmäßige Sicherung wieder einzurichten.

**Erstinstallation im Heimnetz.** Sobald die Freigabe ein Abbild für deinen Prozessor nennt, hole den Quellstand `v1.0.0` für die passenden Compose-Dateien. Lade `ghcr.io/frankmudhenn/postfuchs:1.0.0`. Vergleiche die Prüfsumme mit der Freigabe und trage die vollständige Adresse mit `@sha256:` als `POSTFUCHS_IMAGE` ein. Die Installationsanleitung zeigt, wie du die vier Datenordner einrichtest, `compose.image.yml` einbindest und das erste Konto anlegst. [Abbild installieren](docs/versionen.md#erstinstallation)

**Update von einer Entwicklungsfassung.** Erstelle eine frische Sicherung, prüfe ihr Ergebnis und bewahre deine Einstellungen getrennt auf. Notiere den bisherigen Quellstand und gegebenenfalls den Abbild-Digest. Wechsle nach der Freigabe mit `git fetch --tags` und `git checkout v1.0.0` auf die passende Fassung. Übernimm für das fertige Abbild den geprüften Digest und behalte deine Datenordner und zusätzlichen Compose-Dateien bei. Prüfe nach dem Start die Anmeldung, die Version unter „Über PostFuchs“, einen bekannten Brief und die Sicherung. Für die Rückkehr zu einer älteren Datenbankfassung brauchst du die Sicherung von vor dem Update. [Zum fertigen Abbild wechseln](docs/versionen.md#update-und-rückkehr) · [Weiter selbst bauen](https://github.com/FrankMudhenn/postfuchs/wiki/Aktualisieren)

**Bekannte Einschränkung.** Bricht die Verbindung beim Speichern einer Notiz oder einer selbst angelegten Aufgabe ab, kann der Eintrag schon gespeichert sein. Ein zweiter Klick kann ihn doppelt anlegen. Lass den Entwurf offen. Sobald die Verbindung wieder steht, öffne denselben Brief in einem zweiten Tab und prüfe den Verlauf oder die Aufgaben. Speichere erst erneut, wenn der Eintrag dort fehlt. [Details zu diesem Fall](https://github.com/FrankMudhenn/postfuchs/issues/76)

### English

PostFuchs accepts scanned letters via SFTP, a watched folder, or PDF and photo uploads. Text recognition runs at home. You can choose an AI provider to analyse letters. Letters in the private inbox stay out of that analysis. All accounts in a household share the same archive.

Your to-do list brings together payments, reminders and tasks with the letters they came from. You can check changes to payment details before accepting them. After a restore, PostFuchs reminds you to set up regular backups again.

**First installation on your home network.** Once the release lists an image for your processor, check out `v1.0.0` for the matching Compose files. Pull `ghcr.io/frankmudhenn/postfuchs:1.0.0`. Compare its digest with the release and set `POSTFUCHS_IMAGE` to the full verified image reference containing `@sha256:`. Set up the four data folders, include `compose.image.yml` alongside the base Compose file and start the service. When it shows `healthy`, create your first account. [Create the first account](https://github.com/FrankMudhenn/postfuchs/wiki/Getting-started#create-the-first-account) · [Image installation commands (German)](docs/versionen.md#erstinstallation)

**Updating from a development build.** Make a fresh backup, check that it completed successfully and save your settings separately. Record the previous revision and image digest, if applicable. Once the release is available, run `git fetch --tags` and `git checkout v1.0.0`. If you switch to the prebuilt image, pin it to the verified digest. Keep the same data folders and additional Compose files. After startup, check sign-in, the version under “About PostFuchs”, a familiar letter and your backup settings. Returning to an older database format requires the backup from before the update. [Switch to the prebuilt image (German)](docs/versionen.md#update-und-rückkehr) · [Keep building from source](https://github.com/FrankMudhenn/postfuchs/wiki/Updating)

**Known limitation.** If the connection drops while saving a note or a task you created, the entry may already have been saved. Submitting it again can create a duplicate. Leave the draft open. Once you are back online, open the same letter in a second tab and check its history or task list. Submit again only if the entry is missing. [Issue details](https://github.com/FrankMudhenn/postfuchs/issues/76)
