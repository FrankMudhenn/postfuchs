[Inhalt](Home.md) · [English](Private-letters.md)

# Welche Briefe bleiben bei mir?

**Privat** schließt einen Brief dauerhaft von der KI-Analyse aus. Die Texterkennung läuft weiter auf deinem Server. **Alle Konten im Haushalt können den Brief lesen**, auch wenn du ihn privat ablegst. Für getrennte Post braucht ihr [getrennte Installationen](Haushalt.md).

## Schon beim Eingang entscheiden

| Woher kommt der Brief? | Wie bleibt er privat? |
| --- | --- |
| PDF | Wähle in der **Ablage** zuerst **Ablegen als** → **Privat**, dann **PDF hochladen**. |
| Handyfoto | Prüfe vor dem Absenden im Fotodialog, ob **Privat** ausgewählt ist. |
| Scanner | Nutze ein [Scannerprofil](Briefe-und-Scanner.md) mit dem SFTP-Zielordner `privat`. |
| Scan-Ordner auf dem Server | Lege die Datei in den eingerichteten privaten Eingang, bei der Standardinstallation `postfuchs-daten/scan-privat`. |

Öffne anschließend den Brief. Steht dort **Privat**, ergänze unter **Angaben** den Absender und das Datum. Vergib ein **Schlagwort** und lege bei Bedarf eine [Aufgabe](Aufgaben.md) oder [Zahlung](Zahlungen.md) an.

Ein Ordner namens „Privat“ im **Regal** hat keine Schutzwirkung. Auch **Altbestand** kann ausgewertet werden. Ist eine Datei für die Analyse zu groß oder geschützt, kann **Ohne Analyse ablegen** angeboten werden. Damit überspringst du die Auswertung. Der Brief wird dabei nicht privat.

## Aus Versehen normal eingelesen?

Öffne genau diesen Brief und wähle unter **Status** zuerst **Doch privat**, dann **Als privat markieren**. Das lässt sich nicht rückgängig machen. Prüfe, ob PostFuchs meldet, dass der Brief bereits verschickt wurde. **Was der Anbieter schon erhalten hat, lässt sich nicht zurückholen.** Bei der voreingestellten Wartezeit von null Minuten kann der Versand direkt nach der Texterkennung beginnen.

Auch eine unveränderte Kopie der ursprünglichen Datei im privaten Eingang macht den vorhandenen Brief privat. Ein neuer Scan kann eine andere Datei ergeben. Kontrolliere in diesem Fall beide Briefe, denn der erste kann weiterhin normal abgelegt sein.

## Wo noch Daten stehen

- Die [Sicherung auf dem NAS](Sicherung.md) enthält auch private Briefe. Die Dateien liegen dort unverschlüsselt.
- Aufgaben privater Briefe bleiben bei der automatischen Kalenderübertragung zunächst ausgenommen. Unter **Einstellungen** → **Kalender** kannst du **Aufgaben an Briefen aus ‚privat‘ auch eintragen** wählen. Dann erhält der Kalenderdienst Art, Titel und Fälligkeit. Achte auch beim einzelnen Kalenderexport auf den Titel.

---

[Inhalt](Home.md) · [KI einrichten, Briefe freigeben und Kosten prüfen](KI-und-Kosten.md)
