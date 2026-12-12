[Inhalt](Home.md) · [English](Getting-started.md)

# Von der Anmeldung zum ersten Brief

Zum Ausprobieren reichen dein Browser, der laufende PostFuchs und ein Blatt Papier. Schreib „Weidenweg, Zählerstand am Montag melden“ gut lesbar darauf. Dafür brauchst du weder Scanner noch KI-Schlüssel.

## PostFuchs öffnen

Noch kein Server eingerichtet? Du brauchst einen Linux-Rechner im Heimnetz, Git und Docker mit Docker Compose. Folge der [Anleitung für Linux und Docker Compose](https://github.com/FrankMudhenn/postfuchs/blob/main/docs/betrieb.md#einrichten-mit-docker). Zu Beginn brauchst du unter `postfuchs-daten/` die vier Ordner `scan`, `scan-privat`, `archiv` und `db`. Die Anleitung zeigt, wie du die Rechte für das Konto mit der Nummer 1000 setzt und PostFuchs startest.

Sieh im Ordner `postfuchs` auf dem Server mit `docker compose ps` nach. Sobald beim Dienst `postfuchs` **healthy** steht, kannst du loslegen.

- Am Server selbst öffnest du bei der Standardeinrichtung `http://localhost:3000`.
- Am Handy oder einem zweiten Rechner brauchst du die [HTTPS-Adresse deines Servers](https://github.com/FrankMudhenn/postfuchs/blob/main/docs/betrieb-hinter-proxy.md). `localhost` würde auf dieses Gerät zeigen. Bei einer Zertifikatswarnung kläre zuerst die Verbindung. Gib PostFuchs im Router nicht fürs Internet frei.

## Das erste Konto anlegen

Lege das Konto an, bevor du die Adresse weitergibst. Zeigt die Seite schon **Bei PostFuchs anmelden**, nutze dein bestehendes Konto. Ist das bei einer ganz neuen Installation unerwartet, [prüfe die Einrichtung](https://github.com/FrankMudhenn/postfuchs/blob/main/docs/betrieb.md#5-das-erste-konto-anlegen), bevor du Briefe hochlädst.

1. Öffne auf dem Server im Ordner `postfuchs` mit `docker compose logs postfuchs` das Protokoll. Suche den letzten **PostFuchs-Einrichtungscode**. Jeder Neustart ohne Konto erzeugt einen neuen. Hast du selbst einen Code festgelegt, gilt deiner. Halte den Code und das Protokoll für dich.
2. Fülle **Erstes Konto anlegen** aus. Wähle einen **Benutzernamen** mit 3 bis 32 Zeichen (A–Z, a–z, Ziffern, Punkt, Unterstrich oder Bindestrich) und ein **Passwort** mit mindestens 10 Zeichen. Wiederhole das Passwort. Der **Anzeigename** ist freiwillig.
3. Gib den **Einrichtungscode** ein und wähle **Konto anlegen**. Du bist jetzt angemeldet. Später brauchst du unter **Anmelden** nur Benutzername und Passwort.

Unter **Einstellungen** → **Darstellung** kannst du die **Sprache** für dein Konto ändern.

## Einmal den ganzen Weg ausprobieren

1. Öffne **Ablage** → **Fotos hochladen** und fotografiere den Zettel. Wähle im Dialog **Privat** und lade das Foto als Brief hoch. Der Text wird vor Ort erkannt und der Brief bleibt von der KI-Analyse ausgeschlossen.
2. Öffne den Brief in der **Ablage**. Prüfe, ob **Privat** am Brief steht. Sobald die Texterkennung fertig ist, kannst du in der Ansicht **Text** nachsehen, ob „Weidenweg“ stimmt.
3. Wähle am Brief unter **Aufgaben** die Schaltfläche **Aufgabe anlegen**. Trage „Zählerstand melden“ und den nächsten Montag ein und bestätige mit **Aufgabe anlegen**.
4. Öffne **Zu erledigen**. Dort wartet deine Aufgabe. Hast du den Test abgeschlossen, wähle **Erledigt**.

![In der Handyansicht von „Zu erledigen“ steht unter zwei offenen Zahlungen ein Termin mit der Schaltfläche „Erledigt“.](https://raw.githubusercontent.com/FrankMudhenn/postfuchs/main/site/bilder/fotos/handy.webp)

Teste den Entwicklungsstand nur mit Musterbriefen. Warte für wichtige Unterlagen auf eine ausdrücklich freigegebene Version. Richte vor dem ersten echten Brief eine [Sicherung](Sicherung.md) ein und entscheide, [welche Briefe die KI lesen darf](KI-und-Kosten.md).

---

[Inhalt](Home.md) · [PDFs, Fotos und Scans einlesen](Briefe-und-Scanner.md)
