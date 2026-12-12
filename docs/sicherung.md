# Speicherplatz und Sicherung

Du richtest beides unter „Einstellungen“ → „Speicher und Sicherung“ ein (`/einstellungen/speicher`).

## Speicherplatz

Die Seite zeigt für jede Platte, auf der PostFuchs Ordner hat, wie viel frei ist, wie groß Archiv und Datenbank sind und wie viel jeden Monat dazukommt (gemessen am Archiv, das nach Eingangsmonat sortiert ist). Daraus schätzt sie, wie lange der Platz bei diesem Wachstum noch reicht.

- **Unter 5 GB frei** zeigt jede Seite den Hinweis „Der Speicherplatz wird knapp“.
- **Unter 1 GB frei** (Reserve) nimmt PostFuchs keine neuen Briefe mehr an, damit keiner halb abgelegt wird: Hochladen wird mit einer Meldung abgelehnt, der Scanner-Empfang lehnt die Datei ab (der Scanner zeigt einen Fehler), und ein Scan, der schon übergeben ist, wartet im Übergabeordner („Brief wartet auf freien Platz“). PostFuchs versucht es etwa jede Minute erneut. Sobald wieder Platz ist, geht es beim nächsten Versuch von selbst weiter.

Die Grenzen gelten für jede Platte einzeln. Für einen neuen Brief prüft PostFuchs den Scan-Ordner des Eingangs, über den er kommt, das Archiv und den Datenordner. Ist die Platte eines Scan-Ordners zu voll, nehmen nur die Eingänge keine Briefe mehr an, deren Scan-Ordner auf dieser Platte liegen. Beim Ablegen eines wartenden Scans braucht das Archiv 1 GB plus die Größe des Briefs; bei einem Scan aus „privat“ reicht 1 GB, damit eine private Kopie einen schon abgelegten Brief auch bei knappem Platz noch als privat markieren kann.

## Sicherung aufs NAS

PostFuchs sichert jeden Tag zur eingestellten Stunde alle Dateien des Archivs (Originale, durchsuchbare PDFs, Vorschaubilder) und eine geprüfte Kopie der Datenbank. Übertragen wird nur, was auf dem NAS noch fehlt.

**Briefe aus „privat“ gehören dazu.** PostFuchs schickt sie nie an einen KI-Anbieter. Bei der Windows-Freigabe, SFTP, WebDAV und FTP prüft PostFuchs, dass die Adresse im Heimnetz liegt. Wenn du „Ordner auf dem Server“ wählst, achte darauf, dass der eingebundene Ordner eine Freigabe im Heimnetz ist. PostFuchs kann bei diesem Weg nur den Ordner prüfen. Auf dem NAS liegen alle Briefe **unverschlüsselt**. Wer den Sicherungsordner auf dem NAS lesen kann, kann die Briefe lesen. Gib den Ordner auf dem NAS deshalb nur dem Benutzer frei, mit dem PostFuchs sichert.

### Fünf Wege zum NAS

| Weg | So geht es | Vorteile | Nachteile |
|---|---|---|---|
| **Windows-Freigabe (SMB)** (empfohlen) | Trag Adresse (nur im Heimnetz, etwa `192.168.x.y`), Name der Freigabe, auf Wunsch einen Unterordner, Benutzer und Passwort in der Oberfläche ein. | Geht mit fast jedem NAS. Auf dem Server musst du dafür nichts einrichten. | Die Übertragung ist verschlüsselt, wenn dein NAS SMB 3 mit Verschlüsselung unterstützt. Ohne Verschlüsselung geht sie nur mit deiner ausdrücklichen Erlaubnis. |
| **SFTP direkt zum NAS** | Adresse (nur im Heimnetz, etwa `192.168.x.y`), Benutzer, Passwort und Ordner in der Oberfläche eintragen. | Nichts auf dem Server einzurichten, immer verschlüsselt, Schlüssel des NAS wird geprüft. | Nicht jedes NAS bietet SFTP an, manche nur mit einem Konto, das alle Rechte auf dem NAS hat. |
| **Ordner auf dem Server** | Hänge eine Freigabe des NAS (SMB) auf dem Server ein und [schalte sie in `.env` ein](#freigabe-einhängen-für-ordner-auf-dem-server). | Du kannst einen eigenen NAS-Benutzer ohne Administratorrechte verwenden. | Muss einmal auf dem Server eingerichtet werden. Ob die Übertragung verschlüsselt ist, hängt vom Einhängen ab (SMB 3 mit `seal`). |
| **WebDAV** | Schalte WebDAV (Dateizugriff über eine Webadresse) am NAS ein. Trag Adresse, Port, Ordner, Benutzername und Passwort ein und wähle „Verschlüsselt (https)“. | Geht etwa mit Synology, QNAP und Nextcloud. Über https ist die Übertragung verschlüsselt. | Ohne Verschlüsselung gehen auch Benutzername und Passwort lesbar durchs Netz. Findet die Prüfung auf dem NAS einen beschädigten Dateiinhalt, meldet PostFuchs ihn nur. |
| **FTP** | Schalte FTP (Dateiübertragung übers Netz) am NAS ein. Trag Adresse, Port, Ordner, Benutzername und Passwort ein und wähle „Verschlüsselt (FTPS)“. Das ist FTP über TLS mit der Einstellung „explizit“. | Geht mit vielen NAS, die FTP mit TLS anbieten. Die Übertragung ist verschlüsselt. | Ohne Verschlüsselung gehen auch Benutzername und Passwort lesbar durchs Netz. Findet die Prüfung auf dem NAS einen beschädigten Dateiinhalt, meldet PostFuchs ihn nur. |

### Windows-Freigabe auf dem NAS vorbereiten

1. Schalte den Dienst für Windows-Freigaben (SMB) ein. Schalte SMB 3 und die Verschlüsselung ein, wenn dein NAS sie anbietet. Lass SMB 1 aus.
2. Lege einen eigenen Benutzer nur für PostFuchs an, zum Beispiel `postfuchs-nas`. Gib ihm ein langes Passwort, das du sonst nirgends verwendest.
3. Lege eine eigene Freigabe an, zum Beispiel `Briefsicherung`. Der Name darf bis zu 80 Zeichen lang sein. Erlaubt sind Buchstaben von A bis Z (groß und klein), Ziffern, Leerzeichen, Punkte, Unterstriche, Bindestriche und `$`. Beginne den Namen mit einem Buchstaben, einer Ziffer, `_`, `-` oder `$`. Gib nur dem neuen Benutzer Rechte zum Lesen, Schreiben und Löschen. PostFuchs braucht das Löschen zum Aufräumen alter Stände. Beachte auch die Hinweise zu Cloud-Abgleich und Verknüpfungen unter [Verschlüsselung bei der Windows-Freigabe](#verschlüsselung-bei-der-windows-freigabe).
4. Lege den Unterordner in der Freigabe vorher an, wenn du einen nutzen willst, etwa `PostFuchs`. PostFuchs legt darin den Ordner `postfuchs-sicherung` an. Ohne Unterordner legt es diesen Ordner direkt in der Freigabe an. Notiere die Adresse des NAS, den Namen der Freigabe und gegebenenfalls den Unterordner.

Für „Adresse des NAS“ kannst du eine IPv4-Adresse, eine IPv6-Adresse ohne eckige Klammern oder einen Rechnernamen eingeben. Gib nur die Adresse oder den Namen ein. Ein Port, ein Ordner oder `http://` gehören nicht in dieses Feld. PostFuchs erlaubt private Adressen, Adressen des eigenen Rechners und Adressen, die nur im direkt angeschlossenen Netz gelten. Bei einem Namen müssen alle Adressen, die der Server dafür findet, erlaubt sein. Öffentliche Adressen werden abgelehnt.

### Sicherung in der Oberfläche einrichten

Öffne „Einstellungen“ → „Speicher und Sicherung“. Oben stehen im „Überblick“ die Knöpfe „Jetzt sichern“ und „Verbindung prüfen“. Darunter folgen die drei Bereiche von „Sicherung einrichten“.

- „Zeitplan“ mit „Tägliche Sicherung“ (`an` oder `aus`) und „Uhrzeit“ (von „00:00 Uhr“ bis „23:00 Uhr“). Beides speichert beim Anklicken. Die Uhrzeit gilt in der Zeitzone aus `POSTFUCHS_TIME_ZONE` (siehe [Wann gesichert wird](#wann-gesichert-wird)).
- „Aufheben und warnen“ mit „Tage aufheben“, „Wochen aufheben“, „Monate aufheben“, „Jahre aufheben“ und „Warnen nach Tagen ohne Sicherung“. Hier übernimmt erst „Speichern“ die Eingaben.
- „Wohin und Zugangsdaten“ mit „Wohin“ und je nach Auswahl „Zugang zum NAS“. „Sicherungsweg speichern“ übernimmt die Auswahl, die Felder und die Häkchen zusammen. Mit „Änderungen verwerfen“ setzt du die offenen Eingaben im jeweiligen Bereich zurück.

#### Windows-Freigabe des NAS (SMB)

1. Wähle unter „Wohin und Zugangsdaten“ bei „Wohin“ den Eintrag „Windows-Freigabe des NAS (SMB)“.
2. Fülle unter „Zugang zum NAS“ die folgenden Felder der Reihe nach aus.

   1. „Adresse des NAS“, etwa `192.168.x.y`: Trag die Adresse oder den Namen deines NAS im Heimnetz ein.
   2. „Name der Freigabe“, zum Beispiel `Briefsicherung`.
   3. „Unterordner (freiwillig)“, zum Beispiel `PostFuchs`, falls du ihn angelegt hast. Lass das Feld leer, wenn du direkt in die Freigabe sichern willst.
   4. „Benutzername“, zum Beispiel `postfuchs-nas`.
   5. „Passwort“. Trag das Passwort dieses Benutzers ein.

3. Klicke auf „Sicherungsweg speichern“.

   **Geklappt, wenn** „Gespeichert: Die nächste Sicherung nimmt diesen Weg.“ erscheint.

4. Klicke oben im „Überblick“ auf „Verbindung prüfen“.

   **Geklappt, wenn** „Verbindung klappt: PostFuchs kann in den Sicherungsordner schreiben.“ erscheint.

   Meldet PostFuchs, dass dein NAS die Verbindung nicht verschlüsseln kann, erscheint in „Wohin und Zugangsdaten“ nach den Feldern das Häkchen „Unverschlüsselt übertragen“. Schalte möglichst [die Verschlüsselung auf dem NAS](#verschlüsselung-bei-der-windows-freigabe) ein. Wenn du dich für die Übertragung ohne Verschlüsselung entscheidest, setze das Häkchen, klicke erneut auf „Sicherungsweg speichern“ und wiederhole „Verbindung prüfen“.

5. Schalte unter „Zeitplan“ die „Tägliche Sicherung“ auf „an“. Bei „Uhrzeit“ ist „03:00 Uhr“ voreingestellt; ändere sie, wenn du eine andere Stunde willst. Nach einer Änderung meldet PostFuchs „Gespeichert: Sicherung um … Uhr.“

   **Geklappt, wenn** im „Überblick“ bei „Tägliche Sicherung“ „an“ steht.

6. Klicke oben im „Überblick“ auf „Jetzt sichern“. Warte, bis „Sicherung läuft …“ verschwindet.

   **Geklappt, wenn** unter „Letzte erfolgreiche Sicherung“ der Zeitpunkt von eben steht. Unter „Im letzten Stand“ siehst du die Zahl der Dateien und wie viele neu übertragen wurden. Prüfe, dass keine ausgelassenen Dateien oder beschädigten Kopien gemeldet werden.

#### Die anderen vier Wege

Wähle unter „Wohin und Zugangsdaten“ bei „Wohin“ deinen Weg. Fülle die Felder unter „Zugang zum NAS“ in der angegebenen Reihenfolge aus und klicke auf „Sicherungsweg speichern“.

- Bei **„Direkt zum NAS per SFTP (verschlüsselt)“** folgen „Adresse des NAS“, „Port“ (zum Beispiel `22`), „Benutzername“, „Passwort“ und „Ordner auf dem NAS“ (zum Beispiel `/shares/Briefsicherung`). Der Ordner muss schon da sein. Unter „Schlüssel des NAS“ findest du danach „Schlüssel vom NAS abrufen“ und „Diesen Schlüssel bestätigen“. [Schlüssel des NAS](#der-schlüssel-des-nas-nur-sftp)
- Bei **„Ordner auf dem Server (eingehängte Freigabe des NAS)“** wählst du nur den Weg aus. Er ist erst auswählbar, wenn du den Ordner auf dem Server eingerichtet hast. Die Oberfläche nennt dabei `POSTFUCHS_BACKUP_DIR`; mit Docker trägst du diesen Wert nicht selbst ein, das erledigt `compose.sicherung.yml`. [Freigabe einhängen](#freigabe-einhängen-für-ordner-auf-dem-server)
- Bei **„WebDAV“** folgen „Adresse des NAS“, „Verschlüsselung“ mit „Verschlüsselt (https)“ oder „Ohne Verschlüsselung (http)“, „Port“ (zum Beispiel `443` für https), „Ordner auf dem NAS“ (zum Beispiel `/Briefsicherung` oder leer), „Benutzername“ und „Passwort“.
- Bei **„FTP“** folgen „Adresse des NAS“, „Verschlüsselung“ mit „Verschlüsselt (FTPS)“ oder „Ohne Verschlüsselung (FTP)“, „Port“ (zum Beispiel `21`), „Ordner auf dem NAS“ (zum Beispiel `/Briefsicherung` oder leer), „Benutzername“ und „Passwort“.

Bei verschlüsseltem WebDAV oder FTP findest du nach dem Speichern unter „Zertifikat des NAS“ den Knopf „Zertifikat vom NAS abrufen“. Falls du ein selbst ausgestelltes Zertifikat hast, folge den Schritten unter [Zertifikat des NAS](#das-zertifikat-des-nas-webdav-und-ftp). Bei „Ohne Verschlüsselung“ erscheint erst nach dem Speichern unter dem Passwort das Häkchen „Ich habe das gelesen und erlaube PostFuchs, ohne Verschlüsselung an dieses NAS zu senden.“ Falls du es setzt, klicke erneut auf „Sicherungsweg speichern“. [Ohne Verschlüsselung](#ohne-verschlüsselung-webdav-über-http-ftp-ohne-tls)

Klicke anschließend im „Überblick“ auf „Verbindung prüfen“ und schalte erst nach der Erfolgsmeldung die „Tägliche Sicherung“ ein. Mit „Jetzt sichern“ prüfst du den ersten Lauf.

### Freigabe einhängen für „Ordner auf dem Server“

Das ist der dritte Weg der Tabelle. Lege auf dem NAS einen Benutzer `postfuchs` und eine Freigabe `Sicherung` an, nur für diesen Benutzer. Die Befehle gelten für Debian und Ubuntu.

1. **Werkzeug und Ordner anlegen:** `sudo apt install cifs-utils` und `sudo mkdir -p /mnt/nas-sicherung`.
2. **Zugangsdaten ablegen.** Öffne `sudo nano /root/.nas-postfuchs`, schreib selbst die zwei Zeilen `username=postfuchs` und `password=<Passwort dieses Benutzers>` hinein, speichere und führe `sudo chmod 600 /root/.nas-postfuchs` aus.
3. **Freigabe eintragen.** Öffne `sudo nano /etc/fstab` und hänge diese Zeile unten an, mit der Adresse deines NAS:

```
//<Adresse-des-NAS>/Sicherung  /mnt/nas-sicherung  cifs  credentials=/root/.nas-postfuchs,uid=1000,gid=1000,file_mode=0600,dir_mode=0700,vers=3.0,seal,_netdev,nofail  0  0
```

4. **Einhängen:** `sudo systemctl daemon-reload`, dann `sudo mount /mnt/nas-sicherung`.

   **Geklappt, wenn** `findmnt /mnt/nas-sicherung` eine Zeile mit `cifs` zeigt.

Dann schaltest du den Ordner in `.env` ein, mit `compose.sicherung.yml` in der Zeile `COMPOSE_FILE`. Folge dafür den Schritten samt Prüfung unter [Freiwillige Ordner](betrieb.md#freiwillige-ordner-altbestand-und-sicherungsordner): Wer schon eine solche Zeile oder eine eigene Zusatzdatei hat, ergänzt sie, statt sie zu ersetzen. Der Container sieht eine Freigabe auch, wenn sie erst nach seinem Start eingehängt wird. PostFuchs startet auch, wenn die Freigabe gerade fehlt, solange der Ordner `/mnt/nas-sicherung` selbst da ist; die Sicherung meldet das dann. Der Ordner muss auf einer anderen Platte liegen als Archiv und Datenbank. Eine neue Sicherung legt PostFuchs dort nur an, wenn der Ordner auf einer Netzwerkfreigabe liegt (SMB/CIFS, NFS oder FUSE wie sshfs) oder schon eine PostFuchs-Sicherung enthält. Eine USB-Platte am Server geht deshalb nicht als Sicherungsziel. Ist die Freigabe einmal nicht eingehängt, merkt PostFuchs das daran und sichert nicht auf die eigene Platte („Der Sicherungsordner fehlt …“).

### Verschlüsselung bei der Windows-Freigabe

PostFuchs verlangt zuerst SMB 3 mit Verschlüsselung. Kann dein NAS das nicht, zeigt „Verbindung prüfen“ den Grund an. Nach einer Warnung kannst du die Übertragung ohne Verschlüsselung ausdrücklich erlauben. Dann können andere Geräte in deinem Heimnetz alle übertragenen Briefe mitlesen, auch die aus „privat“. Das Passwort geht nicht im Klartext durchs Netz. Wer die Anmeldung mitschneidet, kann es aber mit Aufwand erraten. Verwende deshalb ein langes Passwort, das du nur für diesen Zugang nutzt.

Die Erlaubnis gilt nur für diese Adresse. Fällt die Verschlüsselung später aus und hast du unverschlüsselte Übertragung nicht erlaubt, hält PostFuchs die Sicherung an und zeigt den Hinweis auf jeder Seite. PostFuchs verwendet nie SMB 1. Auch ohne Verschlüsselung müssen PostFuchs und das NAS die übertragenen Daten signieren, damit sie Änderungen auf dem Weg erkennen.

Schalte auf deinem NAS am besten SMB 3 und Verschlüsselung ein.

PostFuchs prüft, dass dein NAS im Heimnetz liegt, und verbindet sich mit genau der geprüften Adresse. Dein NAS bestimmt, was danach mit den Dateien passiert. Dazu gehören etwa der Abgleich mit einem Cloud-Speicher und DFS-Verknüpfungen, die PostFuchs über die Windows-Freigabe zu anderen Servern führen können. Richte für den Sicherungsordner keine solchen Weiterleitungen und keinen Cloud-Abgleich ein.

Verknüpfungen auf dem NAS (symbolische Links und Junctions) löst das NAS selbst auf. PostFuchs erkennt sie nicht, prüft aber beim Wiederherstellen jede Datei auf Größe und Prüfsumme. Richte im Sicherungsordner keine solchen Verknüpfungen ein.

Bei der Windows-Freigabe bestätigst du keinen Schlüssel wie bei SFTP, weil PostFuchs die Adresse auf das Heimnetz prüft, das gespeicherte Passwort beim Wechsel der Adresse löscht und ohne das passende Passwort kein Gerät die verschlüsselte Verbindung aufbauen kann. Ein Gerät, das sich als dein NAS ausgibt, könnte trotzdem versuchen, das Passwort aus der Anmeldung zu erraten. Auch deshalb hilft ein langes Passwort.

### Der Schlüssel des NAS (nur SFTP)

Nach dem Speichern der Angaben ruft „Schlüssel vom NAS abrufen“ den Schlüssel ab, mit dem sich das NAS ausweist; dabei meldet sich PostFuchs nicht an. Du bestätigst ihn einmal. Danach prüft PostFuchs ihn bei jeder Verbindung, bevor es das Passwort schickt. Meldet sich das NAS mit einem anderen Schlüssel (nach einem Zurücksetzen des NAS oder weil sich ein anderes Gerät als das NAS ausgibt), hält die Sicherung an, und jede Seite zeigt das, bis du den neuen Schlüssel abrufst und bestätigst. Ändern sich Adresse oder Port, musst du den Schlüssel neu bestätigen.

### Das Zertifikat des NAS (WebDAV und FTP)

Mit einem Zertifikat weist sich das NAS bei einer verschlüsselten Verbindung aus. Speichere zuerst die Angaben zum NAS.

- **Das Zertifikat ist für die eingetragene Adresse allgemein gültig.** Es stammt von einer der üblichen Zertifizierungsstellen, etwa Let's Encrypt. Der Name passt zur Adresse und das Zertifikat ist noch gültig. Du musst nichts bestätigen. Auch ein erneuertes, allgemein gültiges Zertifikat nimmt PostFuchs von selbst an.
- **Das Zertifikat ist für die eingetragene Adresse nicht allgemein gültig.** Das kommt etwa vor, wenn das NAS es selbst ausgestellt hat, es abgelaufen ist oder du eine IP-Adresse eingetragen hast, die im Zertifikat fehlt. Wähle „Zertifikat vom NAS abrufen“. PostFuchs ruft es ohne Anmeldung ab und zeigt den Fingerabdruck, eine eindeutige Kennung des Zertifikats. Vergleiche ihn mit dem Fingerabdruck in den Einstellungen des NAS oder mit dem, den dein Browser beim Öffnen der NAS-Oberfläche über dieselbe Adresse und denselben Port anzeigt. Stimmen beide überein, wähle „Zertifikat bestätigen“.

Nach der Bestätigung akzeptiert PostFuchs nur genau dieses Zertifikat. Zeigt das NAS ein anderes, hält die Sicherung an und jede Seite zeigt einen Hinweis, bis du das neue Zertifikat abrufst, prüfst und bestätigst. Das gilt auch, wenn das neue Zertifikat allgemein gültig ist. Mit „Dieses Zertifikat übernehmen“ kehrst du dann zur automatischen Prüfung zurück. Ändern sich Adresse, Port oder Verschlüsselung, musst du ein nicht allgemein gültiges Zertifikat neu bestätigen.

PostFuchs prüft das Zertifikat, bevor Benutzername, Passwort oder ein Brief hinausgeht. Bei FTP prüft es auch jede Verbindung, über die Dateien oder Dateilisten übertragen werden. Eine Option „Zertifikat nie prüfen“ gibt es nicht.

### Ohne Verschlüsselung (WebDAV über http, FTP ohne TLS)

Wähle „http“ für WebDAV oder „FTP“ ohne TLS und speichere zuerst die Adresse und die übrigen Angaben zur Verbindung. Erst danach erscheint das Häkchen unter der Warnung. Setze es und speichere erneut, wenn du die Übertragung erlauben willst.

Ohne Verschlüsselung gehen alle Briefe, auch die aus „privat“, und dein Benutzername und Passwort lesbar durchs Heimnetz. Ein Gerät, das mithört, kann damit auch selbst auf das NAS zugreifen. Das ist unsicherer als eine Windows-Freigabe (SMB) ohne Verschlüsselung, bei der das Passwort nicht lesbar übertragen wird. Lege für diese Sicherung einen eigenen NAS-Benutzer an, der nur auf den Sicherungsordner zugreifen darf. Verwende sein Passwort nirgends sonst.

Die Erlaubnis gilt nur für die gespeicherte Adresse, den Port und die gewählte Verschlüsselung. Ist „https“ oder „FTPS“ gewählt und die verschlüsselte Verbindung klappt nicht, sendet PostFuchs nichts unverschlüsselt.

### Weiterleitungen bei WebDAV und Datenverbindungen bei FTP

PostFuchs folgt bei WebDAV keiner Weiterleitung. Antwortet das NAS mit einer anderen Adresse, erscheint „Das NAS leitet auf eine andere Adresse um“. Hängt das NAS nur einen Schrägstrich (`/`) an den Ordner auf derselben Adresse an, fragt PostFuchs dort einmal nach. Bei FTP gehen auch die Verbindungen für Dateien und Dateilisten immer an die geprüfte Adresse.

### Das Passwort für das NAS

Bei SFTP, der Windows-Freigabe, WebDAV und FTP speichert PostFuchs das Passwort verschlüsselt in der Datenbank. Den Schlüssel dafür legt es in der Datei `backup-key-secret` im Datenordner ab. Das Passwort wird nie wieder angezeigt und steht in keinem Protokoll.

Änderst du den Zugang zu einer Windows-Freigabe, zu WebDAV oder FTP oder ziehst du die Erlaubnis zur Übertragung ohne Verschlüsselung zurück, stoppt PostFuchs die laufende Sicherung beim Speichern.

### Wann gesichert wird

- Einmal am Tag ab der eingestellten Stunde, in der Zeitzone aus `POSTFUCHS_TIME_ZONE` (Voreinstellung `Europe/Berlin`), auch über die Zeitumstellung hinweg. Eine Stunde, die es in der Nacht der Umstellung auf Sommerzeit nicht gibt (2 Uhr), wird zu 3 Uhr; gibt es sie in der Nacht der Umstellung auf Winterzeit zweimal, gilt die zweite. PostFuchs schaut jede Minute nach, ob eine Sicherung fällig ist. Nach dem Einschalten und nach einem Neustart schaut es erst beim nächsten Minutentakt nach, nicht sofort. Fällig ist eine Sicherung, wenn seit der letzten eingestellten Stunde noch keine geklappt hat.
- „Jetzt sichern“ startet sofort; es läuft nie mehr als eine Sicherung gleichzeitig.
- **Das NAS darf schlafen.** Erreicht PostFuchs es nicht, versucht es alle 15 Minuten erneut. Scheitert die Anmeldung oder fehlen Rechte, wartet PostFuchs bis zur nächsten geplanten Sicherung oder bis du den Zugang änderst. So vermeidet es, dass das NAS das Konto wegen vieler Fehlversuche sperrt. Genauso wartet PostFuchs bei einer fehlenden Windows-Freigabe, fehlender Verschlüsselung, einem Zertifikatsfehler oder einer fehlenden Erlaubnis zur unverschlüsselten Übertragung. Erst wenn die letzte erfolgreiche Sicherung älter ist als die eingestellten Tage (Voreinstellung 3), zeigt jede Seite „Die letzte Sicherung ist zu alt“.

### Was auf dem NAS liegt

```
postfuchs-sicherung/
  LIESMICH.txt
  objekte/<ab>/<Prüfsumme>         jede Datei einmal, benannt nach ihrem Inhalt
  staende/<Zeitpunkt>/manifest.json welche Datei wohin gehört
  staende/.unfertig-<Zeitpunkt>/   ein Lauf, der noch läuft oder abgebrochen ist
```

PostFuchs schreibt Dateien erst unter einem vorläufigen Namen und benennt sie dann um. Ein Stand bekommt seinen Namen erst, wenn alles, was er aufführt, auf dem NAS liegt. Eine Datei mit abweichender Größe (etwa eine zu kurze Kopie nach einem Stromausfall) schreibt PostFuchs beim Sichern bei Bedarf neu. Fehlt auf dem Server das Original eines Briefs oder ist es beschädigt, nimmt der neue Stand die intakte Fassung aus einem älteren Stand mit; eine beschädigte Datei ersetzt nie eine gute. Die Seite zählt solche Briefe als ausgelassene Dateien. Bricht eine Sicherung ab (NAS ausgeschaltet, Neustart), bleiben die früheren Stände unverändert.

Bei jeder Sicherung prüft PostFuchs einen Teil der Kopien auf dem NAS. Findet es eine beschädigte Kopie, meldet es sie unter „Speicher und Sicherung“. Bei WebDAV und FTP bleibt es bei der Meldung, wenn die Größe stimmt, aber der Inhalt beschädigt ist. Bei den anderen Wegen kann PostFuchs die Kopie neu schreiben, wenn die passende Datei noch intakt im Archiv liegt und das NAS ein sicheres Ersetzen erlaubt. Prüfe bei einem Hinweis die Festplatten deines NAS und schalte dort die Datenbereinigung (Scrubbing) ein.

### Wie lange Stände bleiben

In der Voreinstellung hebt PostFuchs diese Stände auf:

- **7 Tage:** alle Stände der jüngsten sieben Tage, an denen eine Sicherung geklappt hat.
- **4 Wochen:** den letzten Stand jeder der jüngsten vier Wochen mit einer Sicherung. Eine Woche beginnt am Montag und endet am Sonntag.
- **12 Monate und 3 Jahre:** den letzten Stand jedes der jüngsten zwölf Monate und jedes der jüngsten drei Jahre mit einer Sicherung.

Es zählen nur fertige Stände; ein Lauf, der vor dem Fertigstellen seines Stands abbricht, hinterlässt keinen. PostFuchs zählt in der Zeitzone aus `POSTFUCHS_TIME_ZONE` und überspringt Tage, Wochen, Monate und Jahre ohne fertigen Stand. Die Zahlen änderst du unter „Aufheben und warnen“ in den Feldern „Tage aufheben“, „Wochen aufheben“, „Monate aufheben“ und „Jahre aufheben“. Mit 0 schaltest du Wochen, Monate oder Jahre ab. Mindestens ein Tag bleibt. Nach einer Sicherung löscht PostFuchs ältere Stände und Dateien, die in keinem aufgehobenen Stand mehr vorkommen.

Ein endgültig gelöschter Brief bleibt auf dem NAS, bis der letzte Stand wegfällt, in dem er noch steckt. Wie lange das ist, hängt davon ab, wann der Brief zuletzt gesichert wurde. Lag er schon lange im Archiv, sind es bei den Voreinstellungen je nach Löschdatum rund ein bis zwei Jahre. Kam er erst kurz vor dem Löschen dazu, steckt er nur in wenigen neuen Ständen und ist oft schon nach einigen Tagen oder Wochen auch auf dem NAS weg. Beim endgültigen Löschen zeigt dir der Papierkorb, bis wann der Brief längstens noch in der Sicherung stehen kann. Das ist eine Obergrenze, keine Zusage. Löschst du den Brief am letzten Tag einer Woche, eines Monats oder eines Jahres, kann der Stand dieses Tages ihn noch enthalten. Zählt dieser Stand für die jeweilige Aufbewahrungsstufe, liegt das Datum eine Woche, einen Monat oder ein Jahr später. Bei längeren Pausen zwischen Sicherungen oder wenn PostFuchs nicht aufräumen kann, kann der Brief länger bleiben.

### Alte Stände werden nicht aufgeräumt

PostFuchs hält das Aufräumen an, wenn der Name eines Stands ein Datum in der Zukunft oder ein unmögliches Datum wie den 30. Februar enthält. Neue Sicherungen laufen weiter. Prüfe Datum und Uhrzeit des Servers. Schau dann auf dem NAS im Ordner „postfuchs-sicherung/staende“ nach. Die Ordner heißen nach Datum und Uhrzeit in Weltzeit (UTC), etwa „2026-12-06T02-00-00Z“. Ein solcher Ordner kann eine echte Sicherung sein: Briefe, die du seit diesem Stand endgültig gelöscht hast, stehen vielleicht nur noch dort. Hol dir vorher zurück, was du daraus noch brauchst, und lösch den Ordner erst dann. Die nächste Sicherung räumt wieder auf, sobald alle Standdaten stimmen.

Auch wenn beim Aufräumen ein älterer Stand in der Liste des Sicherungsziels fehlt, der zu Beginn der Sicherung noch da war, löscht PostFuchs nichts und zeigt einen Hinweis. Das passiert, wenn du während einer Sicherung selbst einen Stand gelöscht hast; dann ist alles in Ordnung. Dasselbe gilt, wenn der Ordner der Stände zu Beginn der Sicherung nicht zu sehen war. Sonst war das Sicherungsziel kurz nicht richtig erreichbar oder zeigte nicht alle Ordner. Die nächste Sicherung räumt wieder auf, wenn alle Stände sichtbar sind. Fehlt beim Aufräumen der Stand, den PostFuchs gerade geschrieben hat, löscht PostFuchs ebenfalls nichts und bittet dich, das Sicherungsziel zu prüfen und die Sicherung noch einmal zu starten.

Scheitert das Aufräumen, etwa weil das NAS kein Löschen erlaubt, steht `BACKUP_PRUNE_FAILED` im Protokoll. Unfertige Stände dieses PostFuchs löscht der nächste Lauf, fremde unfertige Stände erst nach einem Tag. Solange ein solcher fremder Stand da ist, löscht PostFuchs keine Dateien.

### Die Datenbank

PostFuchs kopiert die Datenbank mit der Sicherungsfunktion von SQLite, während es weiterläuft, und prüft die Kopie (`PRAGMA integrity_check`). **Nie einfach `postfuchs.sqlite` kopieren**, auch nicht von Hand: Bestätigte Änderungen können noch in `postfuchs.sqlite-wal` stehen und fehlen dann. Wer von Hand sichern will, hält PostFuchs an (`docker compose stop`) oder nutzt `sqlite3 postfuchs.sqlite ".backup kopie.sqlite"`.

### Was nicht gesichert wird

PostFuchs lässt die Geheimnis-Dateien im Datenordner aus (`session-secret`, `ai-key-secret`, `backup-key-secret`, `calendar-key-secret`, `sftp-host-ed25519`, `sftp-host-rsa`). Konten mit ihren Passwörtern, Briefe, Zahlungen, Verträge, Scanner-Konten und die übrigen Einstellungen kommen mit der Datenbank zurück.

- **Anmeldung** – Alle melden sich neu an. Das Wiederherstellen löscht die alten Sitzungen.
- **Sicherung** – Die tägliche Sicherung ist nach dem Wiederherstellen ausgeschaltet, damit PostFuchs keine Briefe an ein inzwischen ersetztes Ziel sendet. Der Hinweis „Sicherung wieder einrichten“ führt zu „Speicher und Sicherung“. Prüfe bei „Ordner auf dem Server“ den eingebundenen Ordner. Trag bei SFTP, Windows-Freigabe (SMB), WebDAV oder FTP das NAS-Passwort neu ein. Für eine unverschlüsselte Übertragung bei SMB, WebDAV oder FTP ist deine ausdrückliche Zustimmung erneut nötig. Prüfe die Verbindung und schalte „Tägliche Sicherung“ wieder ein. Der Hinweis verschwindet, sobald der Sicherungsweg eingerichtet und die tägliche Sicherung eingeschaltet ist.
- **KI-Schlüssel** – Trag ihn unter „Einstellungen“ → „KI-Anbieter“ neu ein.
- **Kalender** – Trag das Passwort unter „Einstellungen“ → „Kalender“ neu ein.
- **Scanner** – Übernimm am Scanner den neuen öffentlichen Serverschlüssel von der Seite „Scanner“.

Ein Sicherungsordner gehört zu einem PostFuchs. Sichern zwei Installationen in denselben Ordner, können sie sich beim Aufräumen gegenseitig Dateien wegnehmen.

## Wiederherstellen

### Was ein älterer Stand bedeutet

Nach dem Wiederherstellen ist deine Ablage wieder auf dem Stand der gewählten Sicherung. Briefe, die du nach dieser Sicherung endgültig gelöscht hast, sind wieder da, auch die, die du aus dem Papierkorb gelöscht hast. Das gilt für jeden Brief, dessen Original im gewählten Stand unbeschädigt enthalten ist; fehlt es, sagt das Wiederherstellen am Ende, wie viele Briefe betroffen sind. Änderungen seit der Sicherung gehen verloren, etwa abgehakte Zahlungen, Notizen und Korrekturen. Beim neuesten Stand betrifft das nur die Zeit seit der letzten Sicherung.

Stellst du über eine vorhandene Installation wieder her (`--ueberschreiben`), bleiben die Dateien neuerer Briefe im Archiv liegen. In der wiederhergestellten Datenbank fehlen sie. PostFuchs zeigt diese Briefe deshalb nicht an, nimmt sie nicht von selbst wieder auf und zeigt dir auch nicht, welche Briefe das sind. Scanne sie neu ein oder lade sie neu hoch.

Hast du das Papier nicht mehr, kannst du das Original aus dem Archiv holen.

1. Suche die Datei im Archivordner unter `<Jahr>/<Monat>/<Prüfsumme>/original.pdf`. Jahr und Monat beziehen sich auf den Eingang des Briefs. Die Prüfsumme ist eine Kennung aus dem Dateiinhalt. Bei einem Brief aus „Fotos hochladen“ heißt die Datei `original.tar`. Entpacke sie (etwa mit `tar -xf original.tar`) und wähle beim Hochladen alle Bilder daraus gemeinsam aus.
2. Kopiere die Datei aus dem Archiv. Sie gehört dem Konto von PostFuchs. Verwende zum Kopieren bei Bedarf `sudo cp`.
3. Lade die Kopie in der Oberfläche hoch. PostFuchs legt den Brief neu an. Der Tag des neuen Hochladens gilt dann als Eingangstag. **War es ein privater Brief, wähle beim Hochladen „Ablegen als“ → „Privat“.** Sonst geht er an den KI-Anbieter, denn die wiederhergestellte Datenbank weiß nicht mehr, dass er privat war.

Bei älteren Ständen aktualisiert PostFuchs die geprüfte Datenbankkopie schon beim Wiederherstellen. Dafür braucht es im Datenordner vorübergehend Platz für das Update neben der bisherigen Datenbank. Die Sicherung selbst bleibt unverändert.

Eine ältere Fassung von PostFuchs kann eine Datenbank aus einer neueren Fassung nicht öffnen. Stelle eine Sicherung deshalb mit der Fassung wieder her, die sie geschrieben hat, oder mit einer neueren. [Zurück zu einer älteren Fassung](betrieb.md#zurück-zu-einer-älteren-fassung)

### Vor dem Wiederherstellen

Stellst du eine Sicherung von vor der Einrichtung des Kalenders wieder her, bekommt PostFuchs beim erneuten Einrichten eine neue Kennung. Damit erkennt er seine früheren Kalendereinträge nicht mehr. Lösche sie vor dem Wiederherstellen über „Alle PostFuchs-Einträge aus dem Kalender entfernen“ oder danach von Hand im Kalender. Siehe [Kalender einrichten](kalender-einrichten.md).

Halte PostFuchs mit `docker compose stop` an. Solange PostFuchs läuft, lehnt das Wiederherstellen ab. Bis zum Ende der Wiederherstellung darf nur dieser Vorgang in den Archiv- und den Datenordner schreiben. Verwende sie währenddessen weder als Scanner-Ziel noch für eine Synchronisierung oder einen anderen Kopiervorgang. Das gilt besonders mit `--beschaedigte-auslassen`, damit ein ausgelassener Pfad leer bleibt. Bei einem neuen Server sind Archiv- und Datenordner leer.

### Stand mit `--liste` auswählen

Führe den Befehl für deinen Sicherungsweg zuerst mit `--liste` aus. Hier ist eine Ausgabe mit zwei erfundenen Ständen.

```text
Fertige Stände (neueste zuerst):
2026-12-07T02-15-09Z
2026-12-06T02-00-05Z
```

Der neueste Stand steht in der ersten Zeile unter der Überschrift. Der Name enthält Datum und Uhrzeit, zu denen PostFuchs den Stand begonnen hat. Das `Z` steht für Weltzeit (UTC). Für den älteren Stand aus dem Beispiel ersetzt du `--liste` durch `--stand 2026-12-06T02-00-05Z`. Übernimm die ganze Zeile einschließlich eines möglichen Zusatzes wie `-2` am Ende. Ohne `--stand` stellt der Befehl den neuesten Stand wieder her.

Wenn es in der Sicherung noch keinen fertigen Stand gibt, erscheint diese Meldung.

```text
Die Sicherung enthält noch keinen fertigen Stand.
```

### Direkt von der Windows-Freigabe (SMB)

Wenn du per SMB sicherst, kannst du direkt vom NAS wiederherstellen. Ersetze `192.168.x.y`, den Freigabenamen und den Benutzernamen durch deine Angaben. Liegt die Sicherung in einem Unterordner, hänge ihn an die Freigabe an, etwa `//192.168.x.y/Sicherung/PostFuchs`. Setze die ganze Adresse in Anführungszeichen, wenn der Name Leerzeichen enthält.

```
docker compose run --rm -it postfuchs node apps/server/dist/restore.js --smb //192.168.x.y/Sicherung --benutzer postfuchs --liste
docker compose run --rm -it postfuchs node apps/server/dist/restore.js --smb //192.168.x.y/Sicherung --benutzer postfuchs
```

Gib das Passwort auf die Frage „Passwort für das NAS“ ein. Die Eingabe bleibt unsichtbar. Bei einem Aufruf ohne Terminal liest der Befehl eine Zeile von der Standardeingabe. Verwende dafür bei Docker `-T` anstelle von `-it`.

PostFuchs verlangt SMB 3 mit Verschlüsselung. Falls dein NAS das nicht kann, kannst du `--unverschluesselt` angeben. Dann können deine Briefe lesbar durchs Heimnetz gehen.

PostFuchs lädt den gewählten Stand in einen Zwischenordner im Datenordner. Auf dieser Platte brauchst du Platz für den Download und die wiederhergestellte Datenbank, auf der Archivplatte für alle wiederhergestellten Briefe. Liegen beide Ordner auf derselben Platte, brauchst du dort Platz für alles zusammen. Auf jeder beteiligten Platte kommt 1 GB Reserve hinzu. PostFuchs prüft Größe und Prüfsumme aller Archivdateien und der Datenbankkopie, bevor es sie wiederherstellt. Fehlt eine Datei oder ist der Download beschädigt, bricht der Vorgang vorher ab. Wenn du solche Archivdateien auslassen willst, verwende den Weg über einen eingebundenen Ordner.

### Direkt per WebDAV oder FTP

Ersetze Adresse, Port, Ordner und Benutzername durch deine Angaben. Gib das NAS-Passwort wie bei der Windows-Freigabe ein. Mit `--liste` siehst du die verfügbaren Stände. Lass die Option weg, um wiederherzustellen.

```
docker compose run --rm -it postfuchs node apps/server/dist/restore.js --webdav https://192.168.x.y:5006/Sicherung --benutzer postfuchs --liste
docker compose run --rm -it postfuchs node apps/server/dist/restore.js --ftp ftp://192.168.x.y/Sicherung --benutzer postfuchs --liste
```

Ist das Zertifikat für die Adresse nicht allgemein gültig und hast du keinen Fingerabdruck angegeben, zeigt der Befehl den Fingerabdruck an und bricht ab. Vergleiche ihn wie oben beschrieben. Stimmen beide überein, rufe denselben Befehl mit `--fingerabdruck` erneut auf. Ersetze `…` durch den vollständigen Fingerabdruck:

```
docker compose run --rm -it postfuchs node apps/server/dist/restore.js --webdav https://192.168.x.y:5006/Sicherung --benutzer postfuchs --liste --fingerabdruck '…'
docker compose run --rm -it postfuchs node apps/server/dist/restore.js --ftp ftp://192.168.x.y/Sicherung --benutzer postfuchs --liste --fingerabdruck '…'
```

Bei `--ftp` verwendet PostFuchs trotz `ftp://` immer FTPS, solange du `--unverschluesselt` weglässt. Der Ordner nach `ftp://<Adresse>/` zählt wie in den Einstellungen ab dem Ordner, in dem du nach der Anmeldung landest. Steht dort ein Ordner ab der obersten Ebene (mit `/` am Anfang), schreib zwei Schrägstriche, etwa `ftp://192.168.x.y//Sicherung`. Für WebDAV über `http://` und für FTP ohne TLS ist `--unverschluesselt` nötig. Der Befehl warnt dann, dass Briefe, Benutzername und Passwort lesbar durchs Heimnetz gehen.

Für den Zwischenordner und die Prüfung vor dem Wiederherstellen gilt dasselbe wie bei SMB. Beschädigte Dateien kannst du nur über einen Ordner auslassen.

### Über einen Ordner

Wenn du per **SFTP** gesichert hast, stellst du die Sicherung über einen Ordner wieder her. Eine direkte Wiederherstellung wie bei SMB, WebDAV oder FTP gibt es für SFTP nicht. Kopiere `postfuchs-sicherung` vom NAS auf den Server, etwa mit einem SFTP-Programm oder `scp -r`, oder hänge den Ordner ein. Die Kopie muss für das Konto mit der Nummer 1000 lesbar sein, unter dem PostFuchs im Container läuft, etwa mit `sudo chown -R 1000:1000 <ordner>`. Gib sie nicht für alle frei; sie enthält alle Briefe. Gib mit `--quelle` den Ordner an, in dem `postfuchs-sicherung` liegt, oder `postfuchs-sicherung` selbst. Beides geht.

Hänge die Freigabe ein (lesen genügt) oder kopiere den Ordner `postfuchs-sicherung` vom NAS auf den Server. In diesem Beispiel liegt die Sicherung unter `/mnt/nas-sicherung`.

```
docker compose run --rm -v /mnt/nas-sicherung:/wiederherstellen:ro postfuchs node apps/server/dist/restore.js --quelle /wiederherstellen --liste
docker compose run --rm -v /mnt/nas-sicherung:/wiederherstellen:ro postfuchs node apps/server/dist/restore.js --quelle /wiederherstellen
```

Für alle Wege gilt: Ohne `--stand <Name>` nimmt PostFuchs den neuesten Stand. Ohne Docker verwendest du nach `npm run build` den Befehl `npm run backup:restore --` mit denselben Optionen. Starte PostFuchs nach erfolgreicher Wiederherstellung mit `docker compose up -d` und richte das oben Genannte neu ein.

### Beschädigte Sicherungen und abgebrochene Wiederherstellung

Beim Wiederherstellen über einen Ordner prüft PostFuchs die Dateien normalerweise beim Kopieren. Bei einem späteren Fehler können bereits zurückgespielte Dateien im Ziel liegen. Wähle für einen vorhandenen Bestand einen unbeschädigten Stand.

Bricht ein normaler Lauf an einer beschädigten Datei ab, liegen im Archiv- und im Datenordner Reste (Sperrdateien, die Markierung `wiederherstellung-laeuft`, schon zurückgespielte Dateien). Leere vor dem Lauf mit `--beschaedigte-auslassen` beide Ordner ganz. Mit Docker, im Ordner der `docker-compose.yml` und bei angehaltenem PostFuchs (die Ordner `postfuchs-daten/archiv` und `postfuchs-daten/db` bleiben selbst bestehen):

```
docker compose stop
sudo find postfuchs-daten/archiv postfuchs-daten/db -mindepth 1 -delete
```

Prüfe vorher den Pfad: Sichere nichts Wichtiges nur dort, denn das Löschen lässt sich nicht rückgängig machen. Ohne Docker leerst du genauso den Archivordner und den Datenordner aus deiner Einrichtung.

Für eine **leere Installation** kannst du dem Befehl `--stand <Name> --beschaedigte-auslassen` mitgeben. Wähle dafür einen Archiv- und einen Datenordner, die fehlen oder vollständig leer sind, auch nach einem abgebrochenen Versuch. PostFuchs prüft dann vorab alle Objekte und lässt fehlende Archivdateien oder Dateien mit abweichender Größe oder Prüfsumme aus. Am Ende nennt es ihre Pfade und die zuordenbaren Briefe. Bei einer unbrauchbaren Datenbankkopie bricht es ab. Auslassen und `--ueberschreiben` lassen sich nicht kombinieren.

Beschädigte Dateien kannst du nur mit `--quelle` auslassen. Hole dazu den Sicherungsordner vom NAS oder häng die Freigabe ein. Gib dann den Ordner mit `--quelle` an.

Das Wiederherstellen prüft jede Datei an ihrer Prüfsumme, schreibt die Datenbank zuletzt und setzt Dateien auf „nur PostFuchs“ (0600, Ordner 0700). Beim Start prüft PostFuchs die Rechte der Datenbankdateien noch einmal und setzt zu offene Rechte zurück. Wiederherstellen in einen Datenordner mit Datenbank oder in ein Archiv mit Dateien geht nur mit `--ueberschreiben`; dann wird die Datenbank ersetzt, die Dateien der Sicherung kommen zu den vorhandenen dazu, und die Geheimnis-Dateien der bisherigen Installation werden gelöscht. PostFuchs legt sie beim nächsten Start neu an, wie auf einem neuen Server.

Wurde das Wiederherstellen mittendrin unterbrochen (etwa durch einen Stromausfall), startet PostFuchs nicht, sondern bittet dich, es noch einmal mit `--ueberschreiben` auszuführen oder mit `--zuruecknehmen` zurückzunehmen (das legt die Datenbank von vorher wieder an ihren Platz und braucht das NAS nicht). So beginnt PostFuchs nie unbemerkt mit einer leeren Datenbank. Das gilt auch für ein erstes Wiederherstellen auf einem neuen Server. `--zuruecknehmen` nimmt nur die Datenbank zurück: Briefdateien, die schon ins Archiv kopiert sind, bleiben dort. Lag die wiederhergestellte Datenbank schon an ihrem Platz und war die von vorher schon gelöscht, bleibt die wiederhergestellte. Gab es vorher keine Datenbank, etwa beim ersten Wiederherstellen auf einem neuen Server, gibt es nichts zurückzulegen: Dann bleibt die wiederhergestellte Datenbank, falls sie schon an ihrem Platz lag, sonst beginnt PostFuchs beim nächsten Start leer mit der Ersteinrichtung. Willst du in diesem Fall die Sicherung haben, führ das Wiederherstellen besser noch einmal mit `--ueberschreiben` aus. Eine Briefdatei, die auf dem Server noch intakt liegt, ersetzt das Wiederherstellen nie durch eine beschädigte Fassung aus der Sicherung. Die Datenbank von vorher liegt bis dahin als `postfuchs.sqlite.vor-wiederherstellung-…` im Datenordner (mit gleich benannten `-wal`- und `-shm`-Dateien, die dazugehören). Fehlen im gewählten Stand Briefe oder sind sie nur beschädigt enthalten, sagt das Wiederherstellen am Ende, wie viele; ein älterer Stand hat sie vielleicht noch (`--liste` zeigt die Stände).

### Nur die Datenbank, ohne Konten

Bei einer Teilwiederherstellung muss die Datenbank auch die Konten enthalten. Fehlen alle Konten, öffnet PostFuchs die Ersteinrichtung erneut. Halte PostFuchs bei der Wiederherstellung vom Netz fern und entferne einen alten `POSTFUCHS_SETUP_CODE` vor dem ersten Start. Nutze bei einer absichtlich leeren Kontentabelle den neu erzeugten Code aus der Startausgabe.
Beim Anlegen des ersten Kontos entfernt PostFuchs alte Sitzungen aus einer solchen Teilwiederherstellung.

## Bewusst nicht unterstützt

- Implizites FTPS (Port 990) und aktives FTP.
- WebDAV-Anmeldung außer Basic (Anmeldung mit Benutzername und Passwort), also kein Digest oder NTLM.
- WebDAV-Weiterleitungen. Nur eine Ordnerabfrage mit angehängtem `/` ist auf derselben Adresse möglich.
- Eine Option „Zertifikat nie prüfen“.
- Ersetzen von Kopien auf dem NAS, deren Inhalt bei der Prüfung als beschädigt auffällt. Bei WebDAV und FTP meldet PostFuchs sie.
- Auslassen beschädigter Dateien beim direkten Wiederherstellen. Das geht nur mit `--quelle`.
- NFS als direkter Sicherungsweg. Eine bereits eingehängte NFS-Freigabe kannst du als „Ordner auf dem Server“ verwenden.

## Tests

Die Tests in `apps/server/test/backup-run.test.ts` vergleichen Archiv und Datenbank nach einer Sicherung bei laufenden Änderungen. `apps/server/test/backup-smb-service.test.ts` prüft zusätzlich die direkte Wiederherstellung von einer SMB-Freigabe.

WebDAV und FTP prüfen `backup-webdav-target.test.ts`, `backup-ftp-target.test.ts`, `backup-remote-service.test.ts` und `backup-tls-trust.test.ts` in `apps/server/test/`.
