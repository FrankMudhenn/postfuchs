[Inhalt](Home.md) · [English](Letters-and-scanners.md)

# Briefe einlesen

Entscheide **vor der Dateiauswahl** in der **Ablage** unter **Ablegen als**, was mit dem nächsten Brief passieren soll. Beim nächsten Öffnen der Seite ist wieder **Normal** voreingestellt.

| Beim Hochladen | Zielordner am Scanner | Was passiert? |
| --- | --- | --- |
| **Normal** | `post` | PostFuchs liest den Text vor Ort. Je nach [KI-Einstellung](KI-und-Kosten.md) geht der Brief anschließend an den Anbieter. |
| **Privat** | `privat` | Du kannst den Text durchsuchen. Die Angaben ergänzt du selbst. Der Brief geht nie an die KI. |
| **Altbestand** | `altbestand` | Falls eingerichtet, für alte Unterlagen. Die Analyse läuft wie bei **Normal**, Zahlungen gelten als erledigt. |

Einen alten vertraulichen Brief liest du zuerst [privat](Private-Briefe.md) ein. Setze danach am Brief den Haken bei **Altbestand**.

## PDF oder Fotos hochladen

- **PDF hochladen** nimmt mehrere PDFs auf einmal an. Jedes PDF ergibt einen Brief. Speichere zusammengehörige Seiten in einer Datei ohne Passwort mit höchstens 50 MB. Enthält deine Auswahl eine zu große oder ungeeignete Datei, wähle die übrigen PDFs noch einmal aus.
- **Fotos hochladen** macht aus allen ausgewählten Fotos **einen** Brief. Nimm mit **Weitere Seite** auch die Rückseite auf. Drehe die Bilder, prüfe Reihenfolge und Ablageart und lade den Brief mit der angezeigten Seitenzahl hoch. Für den nächsten Brief öffnest du den Dialog erneut.

Erlaubt sind bis zu 20 Fotos als JPEG, PNG oder WebP mit höchstens 25 MB je Bild und 100 MB insgesamt. Bei HEIC stellst du die Kamera vorher auf JPEG um.

Warte nach der Erfolgsmeldung kurz. Öffne den Brief in der **Ablage** und prüfe, ob alle Seiten lesbar sind. Bei mehr als 50 Seiten wartet PostFuchs vor der Texterkennung auf **Trotzdem verarbeiten**.

## Direkt vom Netzwerk-Scanner

1. Öffne **Einstellungen** → **Scanner** → **Neues Scanner-Konto**. Gib einen Benutzernamen ein. Wähle **Passwort erzeugen**, bewahre das Passwort sicher auf und wähle **Scanner-Konto anlegen**. Nach dem Anlegen siehst du das Passwort nicht mehr.
2. Lade unter **Öffentlicher Serverschlüssel** den passenden Schlüssel herunter. Importiere ihn am Scanner. Nutze die RSA-Datei, wenn das Gerät Ed25519 nicht kennt.
3. Lege am Scanner ein SFTP-Ziel mit Kennwortanmeldung an. Gib die Heimnetzadresse des Servers, den freigegebenen Scanner-Port (standardmäßig `2222`), das Scanner-Konto und den importierten Schlüssel an. Bei einem Tunnel oder HTTPS-Vorschalt-Dienst kann die angezeigte Host-Adresse von der Serveradresse abweichen.
4. Wähle mehrseitiges PDF ohne Passwort. Trage als Zielordner für den ersten Test `privat` ohne Schrägstrich ein und scanne ein Musterblatt. Lege für `post` ein eigenes Profil an, damit du das Ziel schon am Gerät unterscheiden kannst.

![Unter „Scanner-Konten“ steht ein neues Konto ohne bisherige Verbindung. Darunter kannst du ein weiteres Konto anlegen.](https://raw.githubusercontent.com/FrankMudhenn/postfuchs/main/site/bilder/fotos/scanner.webp)

Siehst du den Testbrief in der **Ablage** mit der Kennzeichnung **Privat**? Falls er fehlt, prüfe am Scanner-Konto **Letzter Verbindungsversuch** und **Letzte empfangene Datei**. Unter **Letzte Verbindung** findest du weitere Hinweise.

Speichert dein Scanner in einem Ordner, lege die PDFs direkt in den beobachteten Scan-Ordner. Unterordner werden übersprungen. Die [Scanner-Anleitung](https://github.com/FrankMudhenn/postfuchs/blob/main/docs/scanner-einrichten.md) erklärt geeignete Laufwerke und zeigt ein Gerätebeispiel.

---

[Inhalt](Home.md) · [Briefe suchen, zuordnen und zurückholen](Ablage.md)
