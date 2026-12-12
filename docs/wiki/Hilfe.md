[Inhalt](Home.md) · [English](Troubleshooting.md)

# Wenn etwas nicht klappt

Öffne auf der betroffenen Seite **Hilfe** → **Ausführliche Hilfe**. Unter **Einstellungen** → **Systemstatus** siehst du, ob Server, Datenbank, Volltextsuche und Eingang arbeiten und wann der letzte Brief ankam.

## Ich komme nicht hinein

- **Die Seite lädt nicht.** Prüfe zuerst, ob du im Heimnetz bist und die richtige HTTPS-Adresse öffnest. Auf dem Server zeigt `docker compose ps` im Ordner `postfuchs`, ob der Dienst läuft. [Probleme beim Start](https://github.com/FrankMudhenn/postfuchs/blob/main/docs/betrieb.md#4-starten)
- **Der Einrichtungscode wird abgelehnt.** Nach einem Neustart ohne Konto gilt nur der jüngste erzeugte Code. Ein selbst gesetzter Code hat Vorrang. [Erstes Konto anlegen](Erste-Schritte.md)
- **Die Anmeldung scheitert.** Verwende deinen Benutzernamen. Nach zu vielen Fehlversuchen warte bis zu 15 Minuten, bevor du es wieder versuchst.

**Passwort vergessen?** Wer den Server betreut, ersetzt im Ordner `postfuchs` den Platzhalter `BENUTZERNAME` durch den Anmeldenamen und führt diesen Befehl aus.

```sh
docker compose exec postfuchs node apps/server/dist/reset-password.js BENUTZERNAME
```

Der Befehl meldet dieses Konto auf allen Geräten ab und zeigt ein neues Passwort an. Halte die Ausgabe privat. Melde dich damit an und ändere das Passwort unter [Einstellungen → Konten](Haushalt.md).

## Der Brief oder seine Zahlung fehlt

| Was siehst du? | Was hilft? |
| --- | --- |
| **Probleme im Eingang** | Lies die Meldung. Prüfe bei einem Scan unter **Einstellungen** → **Scanner** die letzte empfangene Datei und den Zielordner. |
| Kein neuer Brief in der **Ablage** | Leere das Suchfeld, setze die Filter zurück und wähle **Alle Briefe** und **Alle Jahre**. Eine identische Datei kann schon in der Ablage oder im Papierkorb liegen. |
| **Angehalten: viele Seiten** | Prüfe, ob die mehr als 50 Seiten zu einem Brief gehören. Wähle erst dann **Trotzdem verarbeiten**. |
| **Fehlgeschlagen** | Öffne den Brief, lies den Grund unter **Status** und behebe ihn vor **Erneut versuchen**. |
| Kein Eintrag unter **Zu erledigen** | Prüfe unter **Erledigt** und **Zurückgestellt**. Bei **Privat** legst du Zahlungen selbst an. Bei **Altbestand** gelten sie zunächst als erledigt. Prüfe bei anderen Briefen den [Analysestatus](KI-und-Kosten.md). |

## Die Auswertung wartet

**Schlüssel fehlt** heißt, dass du zum Auswerten noch einen API-Schlüssel brauchst. Die Texterkennung läuft weiter. Bei **Analyse angehalten** lies den Hinweis unter **Einstellungen** → **KI-Anbieter**. Prüfe je nach Meldung Guthaben, Ausgabengrenze, Modell oder Verbindung. War der Empfang beim Anbieter unklar, kann **Erneut versuchen** denselben Brief nochmals kostenpflichtig senden.

## Speicher oder Sicherung melden ein Problem

Unter 5 GB freiem Platz warnt PostFuchs, unter 1 GB nimmt es auf der betroffenen Platte keine neuen Briefe mehr an. Prüfe **Speicher und Sicherung**. Schaffe Platz außerhalb der PostFuchs-Datenordner. Ein bereits übernommener Scan wartet, abgelehnte Dateien musst du erneut senden.

Bei **Die letzte Sicherung ist zu alt** prüfe, ob das NAS erreichbar ist. Wähle **Verbindung prüfen**, danach **Jetzt sichern** und kontrolliere [den letzten erfolgreichen Stand](Sicherung.md).

---

[Inhalt](Home.md) · [Das erste Konto anlegen und einen Brief ausprobieren](Erste-Schritte.md)
