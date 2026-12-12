# Lizenzen der verwendeten Bausteine

Hier steht, welche Lizenzen die npm-Pakete und Programme von PostFuchs haben. Die Lizenz für PostFuchs selbst steht in [`LICENSE`](../LICENSE).

## npm-Pakete

`npm run licenses` prüft die Lizenzangaben in `package-lock.json`, auch für indirekte Abhängigkeiten und Pakete für die Entwicklung. Die Prüfung läuft bei jeder Änderung in der CI. Mit `node scripts/check-licenses.mjs --markdown` erhältst du die folgende Übersicht.

Stand: 2026-12-06.

| Lizenz | Anzahl Pakete | davon nur zum Entwickeln |
| --- | ---: | ---: |
| MIT | 769 | 590 |
| Apache-2.0 | 46 | 41 |
| ISC | 28 | 19 |
| BlueOak-1.0.0 | 16 | 10 |
| BSD-3-Clause | 14 | 7 |
| MPL-2.0 | 13 | 13 |
| BSD-2-Clause | 11 | 11 |
| LGPL-3.0-or-later | 10 | 10 |
| Unlicense | 4 | 2 |
| Apache-2.0 AND LGPL-3.0-or-later | 3 | 3 |
| fehlt | 3 | 0 |
| 0BSD | 2 | 1 |
| (MIT OR CC0-1.0) | 1 | 1 |
| Apache-2.0 AND LGPL-3.0-or-later AND MIT | 1 | 1 |
| CC-BY-4.0 | 1 | 1 |

Für FTP verwendet PostFuchs `basic-ftp` (MIT). `webdav-server` (Unlicense) wird nur für Tests in der Entwicklung verwendet.

### Problemfälle

Keine.

Die drei Pakete mit „fehlt“ (`buildcheck`, `cpu-features`, `ssh2`, gebraucht für den Scanner-Empfang per SFTP) geben ihre Lizenz in einem älteren Format an, das `package-lock.json` nicht übernimmt. Laut npm-Register stehen alle drei unter MIT. Sie sind deshalb im Prüfskript als geprüfte Ausnahme für genau diese Version eingetragen; bei einer neuen Version prüft man sie erneut.

## Programme im Container

Quelle: Paketangaben der Distribution, Stand 2026-11-28. Nicht jedes Programm ist in jedem Abbild enthalten; einige bringt ocrmypdf nur als Empfehlung mit.

| Programm | Lizenz |
| --- | --- |
| Node.js | MIT |
| ocrmypdf | MPL-2.0 |
| Tesseract und Sprachdaten deu/eng | Apache-2.0 |
| Leptonica | BSD-2-Clause-ähnlich (Leptonica-Lizenz) |
| Ghostscript | AGPL-3.0-or-later |
| Poppler-Werkzeuge (pdftoppm) | GPL-2.0-only oder GPL-3.0-only |
| qpdf | Apache-2.0 |
| pikepdf | MPL-2.0 |
| img2pdf | LGPL-3.0-or-later |
| Pillow | MIT-CMU (HPND) |
| pdfminer.six | MIT |
| unpaper | GPL-2.0-only |
| pngquant | GPL-3.0-or-later |
| Python | PSF-2.0 |
| tzdata | gemeinfrei |
| Debian-Basis | gemischt |

PostFuchs startet die Werkzeuge als eigenständige Programme. Einige davon nutzen weitere Bausteine aus der Tabelle. Diese Werkzeuge und ihre Abhängigkeiten sind nicht in den eigenen Code von PostFuchs eingebunden. Der Container enthält sie gemeinsam als Zusammenstellung.

ocrmypdf startet unpaper (GPL-2.0-only) nur bei bestimmten Optionen. Wenn du das Container-Abbild weitergibst, bringt es die Lizenztexte der Pakete unter `/usr/share/doc` mit.
