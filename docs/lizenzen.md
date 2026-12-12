# Lizenzen der verwendeten Bausteine

Hier steht, welche Lizenzen die npm-Pakete und Programme von PostFuchs haben. Die Lizenz für PostFuchs selbst steht in [`LICENSE`](../LICENSE).

## npm-Pakete

`npm run licenses` prüft die Lizenzangaben in `package-lock.json`, auch für indirekte Abhängigkeiten und Pakete für die Entwicklung. Die Prüfung läuft bei jeder Änderung in der CI.

So erzeugst du die Übersicht im Markdown-Format mit der Paketanzahl je Lizenz und der Anzahl der reinen Entwicklungsabhängigkeiten. Führe dazu beide Befehle im Wurzelverzeichnis des Projekts aus.

```sh
npm run licenses
node scripts/check-licenses.mjs --markdown
```

Beide Befehle werten das Lockfile der aktuellen Arbeitskopie aus. Wenn du eine Übersicht für eine bestimmte Version ablegen möchtest, verwende den unveränderten Quellstand dieser Version und speichere die Markdown-Ausgabe zusammen mit der Versionsangabe.

Für FTP verwendet PostFuchs `basic-ftp` (MIT). `webdav-server` (Unlicense) wird nur für Tests in der Entwicklung verwendet.

### Geprüfte Ausnahmen

Die drei Pakete mit „fehlt“ (`buildcheck`, `cpu-features`, `ssh2`, gebraucht für den Scanner-Empfang per SFTP) geben ihre Lizenz in einem älteren Format an, das `package-lock.json` nicht übernimmt. Laut npm-Register stehen alle drei unter MIT. Sie sind deshalb im Prüfskript als geprüfte Ausnahme für genau diese Version eingetragen; bei einer neuen Version prüft man sie erneut.

## Programme im Container

Für jeden geprüften Quellstand stellt der [Probelauf](versionen.md#eine-fassung-zur-freigabe-vorbereiten) ein Inventar des gebauten Abbilds bereit. `debian.tsv` nennt Binärpakete, Versionen und die zugehörigen Quellpakete. `copyright-files.txt` listet die Pfade der mitgelieferten Debian-Lizenzhinweise auf. `npm.tsv` und `npm.md` beschreiben das gesamte Lockfile einschließlich der Entwicklungsabhängigkeiten. Die nachstehende Übersicht dient zur Orientierung.

Quelle: Paketangaben der Distribution, Stand 2026-11-28. Nicht jedes Programm ist in jedem Abbild enthalten; einige bringt ocrmypdf nur als Empfehlung mit.

| Programm | Lizenz |
| --- | --- |
| Node.js | MIT |
| ocrmypdf | MPL-2.0 |
| Tesseract und Sprachdaten deu/eng | Apache-2.0 |
| Leptonica | BSD-2-Clause-ähnlich (Leptonica-Lizenz) |
| Ghostscript | AGPL-3.0-or-later |
| Poppler-Werkzeuge (pdftoppm) | GPL-2.0-only oder GPL-3.0-only |
| [smbclient für Sicherungen](https://packages.debian.org/trixie/smbclient) | Lizenzhinweise des Samba-Pakets unter `/usr/share/doc/smbclient/copyright` |
| qpdf | Apache-2.0 |
| pikepdf | MPL-2.0 |
| img2pdf | LGPL-3.0-or-later |
| Pillow | MIT-CMU (HPND) |
| pdfminer.six | MIT |
| unpaper (optional) | GPL-2.0-only |
| pngquant (optional) | GPL-3.0-or-later |
| Python | PSF-2.0 |
| tzdata | gemeinfrei |
| Debian-Basis | gemischt |

PostFuchs startet die Werkzeuge als eigenständige Programme. Einige davon nutzen weitere Bausteine aus der Tabelle. Diese Werkzeuge und ihre Abhängigkeiten sind nicht in den eigenen Code von PostFuchs eingebunden. Der Container enthält sie gemeinsam als Zusammenstellung.

ocrmypdf startet unpaper (GPL-2.0-only) nur bei bestimmten Optionen. Wenn du das Container-Abbild weitergibst, bringt es die Lizenztexte der Pakete unter `/usr/share/doc` mit.
