# Kalender einrichten

PostFuchs trägt offene Aufgaben mit Datum in einen Kalender ein, den du auswählst. Änderst du eine Aufgabe in PostFuchs, wird ihr Kalendereintrag angepasst. Erledigst du die Aufgabe, verschwindet der Eintrag. Änderungen im Kalender wirken sich nie auf PostFuchs aus. PostFuchs kümmert sich nur um seine eigenen Einträge und lässt deine übrigen Termine stehen.

Im Kalender stehen ein kurzer Titel, zum Beispiel „Frist: Widerspruch Stadtwerke“, der Tag und gegebenenfalls Uhrzeit und Ort. In der Beschreibung steht nur „siehe PostFuchs“. Das Brief-PDF wird nicht übertragen. Bei Briefen im Papierkorb und unbearbeiteten, von PostFuchs erkannten Aufgaben aus dem Altbestand bleibt der Eintrag aus. Aufgaben ohne Datum bleiben ebenfalls in PostFuchs. Erkennt PostFuchs dieselbe Frist in zwei Briefen eines Vorgangs und führt sie als eine Aufgabe, erscheint sie auch im Kalender nur einmal.

## Was du brauchst

- PostFuchs läuft, und du bist angemeldet.
- Dein Kalenderdienst unterstützt CalDAV, und du darfst im gewünschten Kalender Termine anlegen.
- Du kennst die Adresse des Kalenderdienstes, deinen Benutzernamen und das passende Passwort. Manche Dienste verlangen ein eigenes Passwort für die Verbindung mit einer App.

## In PostFuchs

1. Öffne „Einstellungen“ → „Kalender“.
2. Trag unter „Verbindung“ die Adresse, den Benutzernamen und das „Passwort oder App-Passwort“ ein. Die passenden Adressen für einige Dienste findest du weiter unten.
3. Klick auf „Verbindung testen“ und wähle den gewünschten Kalender aus der Liste. Nur bei iCloud darf der Kalender auf einem anderen Rechner unter `icloud.com` liegen. In diesem Fall muss ihn ein erfolgreicher Verbindungstest mit demselben Protokoll, Rechnernamen und Port der Server-Adresse sowie demselben Benutzernamen seit dem letzten Start von PostFuchs gefunden haben. Beim Wählen dieses Kalenders muss das Passwort eingetragen sein.
4. Wähle unter „Was in den Kalender kommt“ die Aufgabenarten aus. Anfangs sind „Termin“, „Frist“, „Einreichen“ und „Wiedervorlage“ ausgewählt. Stell ein, wie viele Tage vorher du an Termine sowie an Fristen und Einreichen erinnert werden willst. Bei „0“ fällt die jeweilige Erinnerung weg. Für die übrigen Arten liegt die Erinnerung einen Tag vorher.
5. Schalte „Aufgaben in den Kalender übertragen“ ein und klick auf „Speichern“. PostFuchs startet die Übertragung von selbst. Mit „Jetzt übertragen“ kannst du einen Durchlauf anstoßen und die Wartezeit überspringen, wenn die Übertragung nach einem vorübergehenden Fehler wartet.

Das gespeicherte Passwort wird dir später nicht mehr angezeigt. Du kannst das Passwortfeld leer lassen, solange Server, Rechner des Kalenders und Benutzername gleich bleiben.

## Adressen und Passwörter je Dienst

Am einfachsten geht es mit Nextcloud oder Radicale.

- **Nextcloud.** Lege in Nextcloud unter „Einstellungen“ → „Sicherheit“ ein App-Passwort an. Die Adresse ist zum Beispiel `https://cloud.example.org/remote.php/dav`.
- **Apple iCloud.** Erstelle bei `appleid.apple.com` ein app-spezifisches Passwort. Trag `https://caldav.icloud.com` als Adresse ein.
- **Radicale.** Trag die Adresse deines Kalender-Servers ein, zum Beispiel `https://kalender.example.org/`.
- **Baïkal.** Verwende die Adresse mit `/dav.php` am Ende, zum Beispiel `https://kalender.example.org/dav.php`. Stell in Baïkal die Anmeldeart auf „Basic“.
- **Google Kalender.** Die automatische Übertragung ist hier nicht verfügbar. Klick bei der Aufgabe auf „In Kalender übernehmen“ und importiere die heruntergeladene Termin-Datei in Google Kalender.

## Kalender im Heimnetz

Schalte „Kalender im Heimnetz erlauben“ nur ein, wenn dein Kalender bei dir zu Hause läuft. Damit darf PostFuchs Passwort und Kalendereinträge an Geräte im Heimnetz schicken. Eine Adresse mit `http://` ist dann im Heimnetz erlaubt. Dabei werden Passwort und Einträge unverschlüsselt übertragen. Verwende `https://`, wenn dein Kalenderdienst das anbietet.

## Aufgaben an privaten Briefen

Aufgaben an Briefen aus „privat“ bleiben standardmäßig in PostFuchs. Mit „Aufgaben an Briefen aus ‚privat‘ auch eintragen“ gibst du auch deren Kalendereinträge frei. Bei einem Kalender außerhalb deines Heimnetzes gehen dann Art, kurzer Titel und Fälligkeit der privaten Aufgaben an deinen Kalender-Anbieter. Der Ort bleibt in PostFuchs. Direkt vor dem Senden prüft PostFuchs noch einmal, aus welchem Ordner der Brief stammt. Ändert sich das während der Übertragungsvorbereitung, berücksichtigt PostFuchs den neuen Ordner in der nächsten Runde.

## Wenn es nicht klappt

Unter „Einstellungen“ → „Kalender“ steht, ob die Übertragung läuft, Änderungen warten oder ein Fehler aufgetreten ist. In jedem Durchlauf bearbeitet PostFuchs zuerst Änderungen und Löschungen an vorhandenen Einträgen ohne früheren Fehler, dann neue Einträge und zuletzt Einträge mit früherem Fehler. Treten drei vorübergehende Eintragsfehler in Folge auf, wartet auch der dritte Eintrag auf einen erneuten Versuch und der Durchlauf endet.

- **Der Kalender-Server antwortet vorübergehend nicht.** Vor der ersten Änderung prüft PostFuchs einmal pro Durchlauf, ob der Kalender antwortet. Die Prüfung entfällt, wenn eine Suche im selben Durchlauf schon erfolgreich war oder keine Einträge zu ändern sind. Scheitert die Prüfung vorübergehend, wartet die gesamte Übertragung und versucht es von selbst erneut. Wenn der Kalender antwortet und nur ein einzelner Eintrag vorübergehend scheitert, wartet dieser Eintrag, während die übrigen weiter übertragen werden.
- **Die Übertragung wurde angehalten.** Prüfe je nach Meldung die Adresse, die sichere Verbindung oder die Angaben zur Anmeldung. Ein erfolgreicher Test mit dem gespeicherten Passwort kann die Übertragung fortsetzen. Lass dafür das Passwortfeld leer oder trag dasselbe Passwort ein und lass den Heimnetz-Schalter unverändert. Hast du das Passwort, die Adresse oder den Heimnetz-Schalter geändert, teste die Verbindung und speichere die Änderung. Fehlt der gewählte Kalender, teste die Verbindung und wähle einen anderen.
- **Ein einzelner Eintrag wird abgelehnt.** Die übrigen Aufgaben werden weiter übertragen. PostFuchs versucht es mit dem abgelehnten Eintrag bis zu fünfmal. Danach hilft eine Änderung an der Aufgabe, die sich auf den Kalendereintrag auswirkt, zum Beispiel am Titel oder Datum.
- **Ein Eintrag lässt sich vorübergehend nicht löschen.** Zum Löschen braucht PostFuchs eine Versionskennung (ETag) vom Kalender-Server. Fehlt sie auch beim Lesen des Eintrags, wartet PostFuchs auf einen erneuten Versuch.
- **Du hast eine Sicherung wiederhergestellt.** Trag das Passwort unter „Einstellungen“ → „Kalender“ neu ein, teste die Verbindung und speichere die Angaben.

Stellst du eine Sicherung von vor der Einrichtung des Kalenders wieder her, bekommt PostFuchs beim erneuten Einrichten eine neue Kennung. Damit erkennt er seine früheren Kalendereinträge nicht mehr. Lösche sie vor dem Wiederherstellen über „Alle PostFuchs-Einträge aus dem Kalender entfernen“ oder danach von Hand im Kalender.

## Kalender wechseln oder Einträge entfernen

PostFuchs prüft den Kalender einmal am Tag. Bei laufender, fehlerfreier Übertragung taucht ein im Kalender gelöschter PostFuchs-Eintrag zu einer weiterhin offenen Aufgabe spätestens nach einem Tag wieder auf. Meldet der Kalender eine geänderte Version eines solchen Eintrags, schreibt PostFuchs den Eintrag ebenfalls neu. Um ihn dauerhaft zu entfernen, erledige die Aufgabe in PostFuchs oder schalte die Aufgabenart in den Kalender-Einstellungen ab.

Zum Wechseln testest du die Verbindung, wählst einen anderen Kalender und speicherst. Wenn PostFuchs noch Einträge im bisherigen Kalender vermerkt hat, fragt er vor dem Wechsel nach. Mit „Dort lassen und wechseln“ bleiben diese Einträge dort stehen und werden im alten Kalender nicht weiter gepflegt.

Wenn du die bisherigen Einträge vor dem Wechsel löschen oder die Übertragung mitsamt ihren Einträgen beenden willst, klick unter „Einstellungen“ → „Kalender“ auf „Alle PostFuchs-Einträge aus dem Kalender entfernen“ und bestätige mit „Alle entfernen“. PostFuchs schaltet die Übertragung aus und entfernt seine Einträge aus dem gewählten Kalender. Warte, bis das Entfernen fertig ist. PostFuchs meldet einen Fehler, wenn die Suche scheitert oder Einträge beim Löschen übrig bleiben. Behebe den Fehler und versuch es erneut. Wenn du anschließend in einen anderen Kalender übertragen willst, wähle ihn aus, schalte die Übertragung wieder ein und speichere.

Wenn du nur den Schalter „Aufgaben in den Kalender übertragen“ ausschaltest und speicherst, bleiben die Einträge im Kalender stehen.
