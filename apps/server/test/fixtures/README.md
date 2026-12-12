# PDF-Testdateien für den Server

Frei erfundene PDFs für die Server-Tests. Echte Briefe gehören nie in dieses Verzeichnis.

Erzeugt mit `node apps/server/test/fixtures/erzeugen.mjs` (braucht Ghostscript und OpenSSL). Die Dateien liegen fest im Repo, damit die Tests nicht von diesen Werkzeugen abhängen und immer dieselben Bytes prüfen.

- `rechteschutz.pdf`: Rechteschutz mit Eigentümerpasswort, ohne Passwort zum Öffnen; Drucken, Kopieren und Ändern sind gesperrt. Text: „Erfundene Stadtwerke Musterhausen / Rechteschutzprobe 4417“.
- `signiert.pdf`: digital signiert (PKCS#7, selbst ausgestelltes Zertifikat „Erfundene Testsignatur PostFuchs“, Schlüssel nach dem Erzeugen gelöscht). Text: „Erfundenes Amt Musterhausen / Signaturprobe 5523“.
- `oeffnen-passwort.pdf`: braucht ein Passwort zum Öffnen. Text: „Erfundene Musterkasse / Passwortprobe 6631“.
