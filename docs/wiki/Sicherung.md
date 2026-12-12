[Inhalt](Home.md) · [English](Backup.md)

# Briefe sichern und wiederherstellen

Nur einen Brief versehentlich gelöscht? Versuche zuerst [Papierkorb → Wiederherstellen](Ablage.md). Eine vollständige Wiederherstellung setzt den ganzen Haushalt auf einen früheren Stand zurück.

## Die erste Sicherung auf einem NAS

Ein NAS ist ein eigener Speicher im Heimnetz. PostFuchs sichert das Archiv und eine Kopie der Datenbank. Die tägliche Sicherung ist anfangs aus. **Auch private Briefe liegen auf dem NAS unverschlüsselt.** Beschränke den Zugriff auf den Sicherungsordner.

1. Richte auf dem NAS eine eigene Windows-Freigabe mit SMB 3 und Verschlüsselung ein. Das PostFuchs-Konto auf dem NAS braucht dort Lese-, Schreib- und Löschrechte. Halte die NAS-Adresse, den Freigabenamen und die Zugangsdaten getrennt vom Server bereit.
2. Öffne **Einstellungen** → **Speicher und Sicherung**. Wähle bei **Wohin** den Eintrag **Windows-Freigabe des NAS (SMB)**. Gib die NAS-Adresse, den Freigabenamen und die Zugangsdaten ein. Ergänze bei Bedarf den vorhandenen Unterordner.
3. Wähle **Sicherungsweg speichern** und dann im **Überblick** die Schaltfläche **Verbindung prüfen**. Bei Erfolg kann PostFuchs dort eine kleine Datei schreiben und wieder löschen.
4. Schalte **Tägliche Sicherung** ein und wähle die **Uhrzeit**. Starte mit **Jetzt sichern** die erste Kopie. Warte, bis bei **Letzte erfolgreiche Sicherung** die aktuelle Zeit steht. Prüfe, ob Dateien ausgelassen oder beschädigte Kopien gemeldet wurden.

Unter **Aufheben und warnen** stellst du ein, wie lange alte Stände bleiben und wann du bei fehlender Sicherung gewarnt wirst. Wähle dort **Speichern**. [Weitere Sicherungswege](https://github.com/FrankMudhenn/postfuchs/blob/main/docs/sicherung.md#fünf-wege-zum-nas) sind SFTP, WebDAV, FTP und eine am Server eingebundene NAS-Freigabe.

## Den Ernstfall mit leeren Ordnern üben

Prüfe gelegentlich, ob du eine Sicherung auf einem zweiten Rechner wieder einspielen kannst. Lass den Testrechner nicht in dasselbe Sicherungsziel schreiben. Bewahre die Serverkonfiguration gesondert auf.

1. Bereite auf dem neuen Server [die ersten drei Einrichtungsschritte](https://github.com/FrankMudhenn/postfuchs/blob/main/docs/betrieb.md#einrichten-mit-docker) vor. Verwende die gleiche oder eine neuere PostFuchs-Version. Beim Bau aus dem Quelltext führe `docker compose build` aus. **Starte PostFuchs noch nicht.** Archiv- und Datenbankordner müssen für die Probe leer sein.
2. Liste im Ordner `postfuchs` die Stände auf. Ersetze in diesem SMB-Beispiel NAS-Adresse, Freigabe und Benutzer, ergänze bei Bedarf den Unterordner im Pfad. Gib das Passwort erst auf Nachfrage ein.

   ```sh
   docker compose run --rm -it postfuchs node apps/server/dist/restore.js --smb //192.0.2.30/Sicherung --benutzer postfuchs --liste
   ```

3. Wähle anhand der Startzeit in Weltzeit (UTC) einen Stand aus. Wiederhole für die leeren Ordner den Befehl und ersetze `--liste` durch `--stand` und den vollständigen Namen aus der Liste. Ohne diese beiden Optionen würde PostFuchs den neuesten Stand einspielen.

## Auf dem bisherigen Server wiederherstellen

Halte PostFuchs mit `docker compose stop` an und lege den jetzigen Stand separat beiseite. **Änderungen seit der gewählten Sicherung gehen beim Überschreiben verloren**, auch abgehakte Zahlungen. Später gelöschte Briefe können wieder auftauchen. Lies vor dem Überschreiben [die Folgen für neuere Briefe und die vollständige Anleitung](https://github.com/FrankMudhenn/postfuchs/blob/main/docs/sicherung.md#wiederherstellen). Dort stehen auch die Befehle für andere Sicherungswege. Eine SFTP-Sicherung stellst du über einen Ordner wieder her.

## Nach einer erfolgreichen Wiederherstellung

Starte die aus dem Quelltext gebaute Fassung mit `docker compose up -d`. Melde dich mit einem Konto aus der Sicherung an. Öffne einen bekannten Brief und vergleiche Zahlungen mit deinen Aufzeichnungen.

**War das eine Probe?** Halte die Testkopie jetzt mit `docker compose stop` an. Lass den Testrechner von KI, Kalender, Scanner und täglicher Sicherung getrennt.

**Nur auf dem Server, den du künftig verwendest**

- Prüfe die [KI-Freigaben](KI-und-Kosten.md), bevor du den KI-Schlüssel wieder einträgst. Gib das Kalenderpasswort bei Bedarf neu ein.
- Übernimm am Scanner den neuen öffentlichen Serverschlüssel.
- Die tägliche Sicherung ist jetzt aus. Prüfe das Sicherungsziel, trage das NAS-Passwort neu ein, teste die Verbindung und schalte die tägliche Sicherung wieder ein.

---

[Inhalt](Home.md) · [PostFuchs aktualisieren](Aktualisieren.md)
