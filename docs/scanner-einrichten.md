# Scanner einrichten

PostFuchs bringt einen eigenen Empfang für Netzwerk-Scanner mit (SFTP). Der Scanner schickt jeden Scan direkt an PostFuchs; es muss dafür kein NAS laufen, und auf dem Server musst du nichts einrichten (kein eigenes Benutzerkonto, keine Ordnerrechte). Der eingebundene Scan-Ordner bleibt als zweiter Weg bestehen.

## Welche Scan-Ordner gehen

- **Lokaler Ordner (empfohlen):** Du kannst einen Ordner auf der Platte des Servers als Scan-Ordner einrichten. Er erfüllt alle Bedingungen unten.
- **Eingebauter Empfang (SFTP):** Dein Scanner schickt die Datei direkt an PostFuchs. Sie landet im geschützten Übergabeordner des eingerichteten Scan-Ordners. Mit einem lokalen Scan-Ordner brauchst du dafür keine Netzfreigabe.
- **Eingehängtes Netzlaufwerk:** SMB/CIFS, NFS oder eine per FUSE eingebundene Freigabe gehen nur, wenn sie alle drei Bedingungen erfüllen:
  1. **Feste Dateinummern:** Jede Datei behält ihre Inode-Nummer, solange es sie gibt.
  2. **Echte Benutzerrechte:** Der Unterordner `.postfuchs-uebergabe` muss dem PostFuchs-Konto gehören und für andere Konten gesperrt sein.
  3. **Verschieben innerhalb der Freigabe:** Der Übergabeordner muss auf demselben eingehängten Laufwerk liegen wie der Scan-Ordner.

PostFuchs muss im Scan-Ordner lesen und schreiben können. Seinen Unterordner `.postfuchs-uebergabe` legt er selbst an und verschiebt Scans dorthin. Pauschal für die ganze Freigabe festgelegte Rechte (zum Beispiel CIFS mit `dir_mode=0755`) genügen nicht, wenn der Unterordner dadurch für andere Konten offen bleibt.

Gib jedem Scan-Ordner das Sticky-Bit. Der Ordner gehört dabei dem PostFuchs-Konto, und das Scanner-Konto schreibt über die Gruppe hinein: `chmod 1770 /pfad/zum/scan-ordner`. Dann darf das Scanner-Konto im Scan-Ordner nur seine eigenen Dateien umbenennen oder löschen, nicht aber den Übergabeordner. Ohne Sticky-Bit könnte es den Übergabeordner umbenennen. Briefe, die darin noch warten, übernimmt PostFuchs dann nicht mehr von selbst und meldet „Übergabeordner verschwunden“. Bei einem Netzlaufwerk muss der Dateiserver dasselbe verhindern.

### Nicht unterstützte Freigaben

- **CIFS mit `noserverino`:** Dein Rechner vergibt die Dateinummern dann selbst, statt die des Dateiservers zu übernehmen. Ob das so ist, zeigt `grep cifs /proc/mounts`: Steht bei der Freigabe `noserverino`, ist sie ungeeignet. Linux schaltet auch von selbst darauf um, wenn der Dateiserver keine Nummern liefert.
- **FUSE-Freigaben, die die Nummern selbst vergeben:** Manche FUSE-Freigaben tun das. Prüfe sie wie unten beschrieben.
- **Freigaben mit festen Rechten, die den Übergabeordner offen lassen:** Das betrifft Rechte, die für die ganze Freigabe gelten und den Übergabeordner für andere Konten öffnen oder einem anderen Konto zuschreiben, zum Beispiel CIFS mit `dir_mode=0755`.

So prüfst du die Dateinummern einer Freigabe: Leg darin eine Datei an und lies ihre Nummer mit `ls -i`. Häng die Freigabe aus und wieder ein, und lies die Nummer noch einmal. Ändert sie sich, ist die Freigabe für PostFuchs ungeeignet.

Wenn deine CIFS-Freigabe stabile Dateinummern vom Server liefert, häng sie mit `serverino` ein, um diese Nummern zu verwenden. Sonst nutze einen lokalen Scan-Ordner. Unterstützt dein Scanner SFTP, kannst du direkt an den eingebauten Empfang senden und den Scan-Ordner lokal einrichten.

### Woran du eine ungeeignete Freigabe erkennst

PostFuchs vergleicht beim Übernehmen eines Scans und beim Hochladen die Geräte- und Inode-Nummer. Zusammen kennzeichnen sie eine Datei unabhängig von ihrem Namen. Für diese Prüfung gibt es keinen Schalter.

- **Hochladen in der Oberfläche scheitert:** PostFuchs vergleicht die Nummern der geschriebenen Datei mit denen unter dem endgültigen Namen. Weichen sie ab, entfernt er die Datei unter dem endgültigen Namen wieder und meldet „Der Eingangsordner ist gerade nicht erreichbar. Bitte versuche es später.“ Dieselbe Meldung erscheint auch, wenn der Ordner wirklich fehlt.
- **Scans bleiben liegen:** Stimmen die Nummern beim Öffnen nicht mehr mit denen beim Auflisten überein, bleibt ein Scan im Scan-Ordner liegen. PostFuchs prüft ihn bei den nächsten Durchläufen erneut. Der Hinweis „Probleme im Eingang“ meldet dazu nichts. Ein Scan, der lange nicht ankommt, kann also an der Freigabe liegen.
- **„Übergabe gestört“:** Fehlen echte Benutzerrechte, zeigt der Hinweis „Probleme im Eingang“ diese Meldung für den betroffenen Ordner, und im Protokoll steht `HANDOVER_DIR_INVALID`. PostFuchs übernimmt dann aus diesem Ordner keine Scans, und Hochladen in diesen Ordner geht nicht.

### Hochladen auf Laufwerke ohne harte Links

Beim Hochladen gibt PostFuchs der fertigen Datei einen Namen mit zufälligem Zusatz. Er versucht zuerst einen harten Link anzulegen, also einen zweiten Namen für dieselbe Datei. Ist der Name schon belegt, wählt PostFuchs einen neuen.

Wenn das Laufwerk keine harten Links unterstützt oder das Anlegen verweigert, benennt PostFuchs die Datei stattdessen um. Er prüft vorher, ob der Zielname frei ist. Beim Umbenennen bietet Node.js keinen Schutz vor Überschreiben. Entsteht genau zwischen der Prüfung und dem Umbenennen eine Datei mit demselben Namen, kann sie überschrieben werden. Einen Schalter, der das Hochladen auf solchen Laufwerken abschaltet, gibt es nicht.

Das kann nur jemand ausnutzen, der im Scan-Ordner schreiben darf. Gib dort nur vertrauenswürdigen Konten Schreibrecht. Um diesen Weg beim Hochladen zu vermeiden, nutze einen lokalen Scan-Ordner, in dem PostFuchs harte Links anlegen kann. Scans selbst betrifft das nicht: PostFuchs verschiebt sie in einen eigenen, frisch angelegten Unterordner seines Übergabeordners, und der eingebaute Empfang legt sie gleich dort ab.

## Was du brauchst

- PostFuchs läuft, und du bist angemeldet.
- Der Scanner kann „Scannen an SFTP“ (beim Brother ADS-2400N heißt das Profil „SFTP“).
- Der Port des Empfangs ist vom Scanner aus erreichbar. Mit Docker ist das der Port aus `POSTFUCHS_SFTP_PUBLISH` in `.env`, ohne Eintrag 2222. Im Container bleibt es immer 2222, deshalb zeigt die Seite „Scanner“ 2222. Ist der Port auf dem Server schon belegt, startet der Container nicht; dann in `.env` einen anderen Port eintragen (etwa `POSTFUCHS_SFTP_PUBLISH=2022`), `docker compose up -d` ausführen und diesen Port am Scanner verwenden.

## In PostFuchs

1. Öffne „Einstellungen“ → „Scanner“ (`/einstellungen/scanner`).
2. Lege unter „Neues Scanner-Konto“ einen Benutzernamen an, zum Beispiel `scanner`. Klick auf „Passwort erzeugen“ und notiere das Passwort; es wird danach nicht mehr angezeigt.
3. Lade unter „Öffentlicher Serverschlüssel“ die passende Datei herunter. Brother-Geräte brauchen die RSA-Datei (`postfuchs-rsa.pub`).
4. Oben auf der Seite stehen Host-Adresse, Port-Nummer und die Zielordner.

Die Zielordner:

- `post`: normale Briefe. Sie werden archiviert, durchsuchbar gemacht und vom gewählten KI-Anbieter ausgewertet.
- `privat`: Briefe, die nie an einen KI-Anbieter gehen. Sie werden archiviert und durchsuchbar gemacht; die Angaben trägst du von Hand ein. Für einen bereits eingelesenen Brief nutze „Doch privat“. Eine unveränderte Kopie der Originaldatei im privaten Eingang macht den vorhandenen Brief ebenfalls privat. Ein neuer Scan kann als eigener Brief eingehen. Was schon beim Anbieter angekommen ist, lässt sich nicht zurückholen.
- `altbestand` (nur, wenn du den [Altbestand-Ordner](betrieb.md#freiwillige-ordner-altbestand-und-sicherungsordner) eingerichtet hast): alte Unterlagen, die du nachscannst. Sie werden ausgewertet und abgelegt wie normale Briefe, ihre Zahlungen gelten aber als erledigt und erscheinen nicht unter „Zu erledigen“. Ein alter privater Brief gehört nach `privat`; auf seiner Seite in der Ablage kannst du ihn danach in den Altbestand legen.

## Am Brother ADS-2400N

Die Namen stehen so in der Weboberfläche des Scanners (deutsche Firmware).

1. Öffne die Weboberfläche des Scanners im Browser (seine IP-Adresse) und melde dich an.
2. **Serverschlüssel importieren:** Netzwerk → Sicherheit → Öffentlicher Serverschlüssel → „Öffentlichen Serverschlüssel importieren“. Wähle `postfuchs-rsa.pub` aus und sende.
3. **Profil anlegen:** Unter „Scannen“ das Profil für „Scannen an FTP/SFTP/Netzwerk“ suchen, ein freies Profil auf „SFTP“ stellen und öffnen.
4. Trag ein:
   - Profilname: zum Beispiel `PostFuchs`
   - Host-Adresse: die Adresse des Servers, wie auf der Seite „Scanner“
   - Benutzername und Kennwort: das Scanner-Konto aus PostFuchs
   - Authentifizierungsmethode: „Kennwort“
   - Öffentlicher Serverschlüssel: den eben importierten
   - Zielordner: `post` (ohne Schrägstrich am Anfang); für ein zweites Profil „privat“ entsprechend `privat`, für ein drittes Profil „Altbestand“ `altbestand`
   - Dateityp: „PDF mehrseitig“. Nicht „Sicheres PDF“: ein PDF mit Kennwort kann PostFuchs nicht lesen.
   - Port-Nummer: die von der Seite „Scanner“ (mit Docker 2222, nicht 22)
5. Senden.
6. Scanne einen Brief mit diesem Profil. Er erscheint nach wenigen Sekunden in der Ablage.

## Wenn es nicht klappt

Die Seite „Scanner“ zeigt bei jedem Konto den letzten Verbindungsversuch und die letzte empfangene Datei. Hat der Scanner etwas versucht, was PostFuchs nicht erlaubt (zum Beispiel eine Datei umzubenennen), steht das darunter. Fehlgeschlagene Anmeldungen und abgelehnte Dateien erscheinen außerdem auf jeder Seite unter „Probleme im Eingang“.

Unter „Letzte Verbindung“ steht, welche Verschlüsselungsverfahren das Gerät angeboten hat und woran die Verbindung gescheitert ist.

### Ältere Scanner zulassen

Manche Scanner beherrschen nur ältere Verschlüsselungsverfahren (Berichte gibt es für mehrere Brother-Geräte). Dann scheitert die Verbindung beim „Schlüsselaustausch“ oder beim „Server-Schlüssel“, und die Seite schlägt den Schalter „Ältere Scanner zulassen“ vor.

Der Schalter erlaubt genau zwei zusätzliche Verfahren: den Schlüsselaustausch `diffie-hellman-group14-sha1` und die Signatur `ssh-rsa`. Beide beruhen auf SHA-1, das seit Jahren als veraltet gilt. Damit könnte jemand in deinem eigenen Heimnetz mit sehr großem Aufwand eine Übertragung vielleicht mitlesen. Außerhalb des Heimnetzes ist der Empfang nicht erreichbar. Schalte ihn deshalb nur ein, wenn dein Scanner sich sonst nicht verbinden kann. Geräte, die mehr können, nutzen auch bei eingeschaltetem Schalter die modernen Verfahren.

Manche Betriebssysteme verbieten SHA-1-Signaturen ganz (etwa Fedora in der Voreinstellung). Läuft PostFuchs direkt auf so einem System statt im Container, hilft der Schalter nicht; die Seite sagt das dann.

## Grenzen

- Je Datei höchstens 50 MB (wie beim Hochladen in der Oberfläche), ein Foto höchstens 25 MB.
- Angenommen werden PDFs und Fotos (JPEG, PNG, WebP), erkannt am Inhalt, nicht am Namen.
- Ist auf dem Server weniger als 1 GB frei (im Scan-Ordner, im Archiv oder im Datenordner), nimmt der Empfang keine Datei an; die Seite „Speicher und Sicherung“ zeigt, wo es knapp ist.
- Höchstens 4 Verbindungen gleichzeitig, 2 je Gerät; eine Verbindung dauert höchstens 10 Minuten; wer sich nicht innerhalb von 30 Sekunden anmeldet, wird getrennt.
- Nach 10 falschen Passwörtern je Benutzername und Gerät (oder 50 je Gerät) in 15 Minuten nimmt der Empfang von diesem Gerät für den Rest der 15 Minuten keine Anmeldung mehr an.
- Ohne Scanner-Konto nimmt der Empfang nichts an.

## Server-Schlüssel nach einer Wiederherstellung

Wenn du Server-Schlüssel von Hand wiederherstellst, müssen `sftp-host-ed25519` und `sftp-host-rsa` gewöhnliche Dateien im PostFuchs-Datenordner sein. Gib sie dem Betriebssystemkonto von PostFuchs und setze die Dateirechte auf `0600`. PostFuchs versucht zu offene Rechte beim Laden selbst zu korrigieren und schreibt darüber eine Warnung ins Log. Bei Dateien mit mehreren Namen (Hardlinks) und zu offenen Rechten bleibt der Scanner-Empfang aus. Ersetze sie durch eigene Dateien mit Rechten `0600`. Bei symbolischen Links, anderen Dateitypen oder nicht korrigierbaren Rechten startet der Scanner-Empfang nicht.
