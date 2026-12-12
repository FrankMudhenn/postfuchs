# Testdateien

Frei erfundene PDFs und Fotos für die Browser-Tests. Echte Briefe gehören nie in dieses Verzeichnis.

- `erfundene-musterrechnung.pdf` mit der Seitenvorschau `erfundene-musterrechnung-seite-001.jpg` (erzeugt mit `pdftoppm -jpeg -r 50`): der Brief aus `e2e/seed/basis.mjs`, eingespielt von `e2e/seed/ablage.mjs`.
- `erfundene-jahresabrechnung.pdf` mit der Seitenvorschau `erfundene-jahresabrechnung-seite-001.jpg` (mit Pillow bei 150 dpi erzeugt) für die Bildschirmfotos der Projekt-Webseite, eingespielt von `e2e/seed/webseite.mjs`.
- `erfundene-jahresabrechnung-en.pdf` ist die englische Stromrechnung für dieselben Aufnahmen. Die Vorschau `erfundene-jahresabrechnung-en-seite-001.jpg` wurde mit `pdftoppm -jpeg -r 150 -singlefile` erzeugt.
- `erfundenes-foto-seite-1.jpg`, `erfundenes-foto-seite-2.png`, `erfundenes-foto-seite-3.jpg`: kleine erfundene „Fotos“ (600 × 850 Bildpunkte, ohne Aufnahmedaten, erzeugt mit Pillow) für den Foto-Upload in `e2e/tests/fotos.spec.ts`.
