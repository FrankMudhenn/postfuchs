# Das Handbuch ins GitHub-Wiki übernehmen

Das Handbuch steht in [`docs/wiki/Home.md`](wiki/Home.md). Zu jedem Thema gibt es eine deutsche und eine englische Seite. [`_Sidebar.md`](wiki/_Sidebar.md) enthält die Seitennavigation. Die Kapitel sind mit relativen Links wie `[Ablage](Ablage.md)` verbunden. So kannst du das ganze Handbuch direkt im Projekt lesen, auch bevor das Wiki eingerichtet ist.

## Vor der Veröffentlichung

- Prüfe, ob die Bezeichnungen zu `apps/web/src/locales/de/` und `apps/web/src/locales/en/` und die Schritte zu den Tests unter `e2e/tests/` passen. Trage ein neues Kapitel in der Tabelle auf der Startseite in einer Zeile ein, links auf Deutsch und rechts auf Englisch. Verlinke beide Seiten in der Seitenleiste. Jedes Kapitel braucht Links zur Startseite und zur anderen Sprachfassung.
- Das Handbuch verwendet die Playwright-Aufnahmen der Projektseite mit einem erfundenen Haushalt. Sie entstehen in `e2e/webseite/` aus den Beispielen unter `e2e/seed/`. Die deutschen Bilder liegen unter `site/bilder/fotos/`, die englischen unter `site/en/bilder/fotos/`. Sie sind über `raw.githubusercontent.com` eingebunden.
- Weitere Bilder aus dem Projekt kannst du auch relativ zur jeweiligen Seite einbinden. Verwende erfundene Beispiele und prüfe vor dem Veröffentlichen Bildsprache, Zuordnung zum Text und Alternativtext. Sobald Handbuch und Bilder auf `main` liegen, prüfe die öffentliche Erreichbarkeit der Bilder und der externen Links.
- Prüfe in einer aktuellen, sauberen Arbeitskopie von `main` im Projektordner mit `node scripts/check-wiki.mjs` die Navigation, die Sprachwechsel, die Verweise auf die Dokumentation und die lokalen Bilddateien. Die Prüfung kontrolliert auch, ob `README.md` auf deutsche und `README.en.md` auf englische Wiki-Kapitel verweisen und ob die verlinkten Abschnitte existieren. Für eine Prüfung vorab kannst du als Argument den Ordner `site` der vorgeschlagenen Website-Fassung angeben. Die Prüfung arbeitet ohne Netz. Ohne `--export` schreibt sie keine Dateien.

## Geprüften Stand übernehmen

Das [GitHub-Wiki](https://github.com/FrankMudhenn/postfuchs/wiki) hat ein eigenes Git-Repository. Ein Merge im Projekt aktualisiert das Wiki allein noch nicht. Du brauchst Schreibrecht im Wiki und ein eingerichtetes Wiki mit einer ersten Seite. Fehlt diese, muss die Projektverwaltung das Wiki zuerst einrichten.

1. Klone das Wiki frisch neben das Projekt. Prüfe vor dem Kopieren, ob es dort Änderungen an den betreffenden Seiten gibt, die du erst ins Projekt übernehmen musst.

   ```sh
   git clone https://github.com/FrankMudhenn/postfuchs.wiki.git ../postfuchs-wiki
   git -C ../postfuchs-wiki log -5 --oneline
   ```

2. Erzeuge im Projektordner eine geprüfte Kopie für das Wiki. Wähle dafür einen neuen, noch nicht vorhandenen Ausgabeordner. Der Export ersetzt die Kapitelverweise durch vollständige Wiki-Adressen ohne `.md`. Aus relativen Bildpfaden macht er öffentliche Bildadressen im Projekt. Bereits vollständige Adressen bleiben unverändert. Kopiere die Ausgabe in die oberste Ebene des Wiki-Repositorys. Prüfe bei umbenannten Kapiteln auch die bisherigen Links.

   ```sh
   node scripts/check-wiki.mjs --export ../postfuchs-wiki-export
   cp ../postfuchs-wiki-export/*.md ../postfuchs-wiki/
   git -C ../postfuchs-wiki status --short
   git -C ../postfuchs-wiki add -- '*.md'
   git -C ../postfuchs-wiki diff --cached --check
   git -C ../postfuchs-wiki diff --cached
   ```

3. Prüfe, dass nur die beabsichtigten Seiten geändert sind. Übernimm erst dann die Änderungen und veröffentliche sie im Wiki.

   ```sh
   git -C ../postfuchs-wiki commit -m "Handbuch auf Deutsch und Englisch aktualisieren"
   git -C ../postfuchs-wiki push
   ```

4. Öffne anschließend die [Startseite](https://github.com/FrankMudhenn/postfuchs/wiki/Home). Prüfe Seitenleiste, Sprachwechsel in beide Richtungen, Bilder und Links zu den Anleitungen im Projekt. Korrigiere Fehler in den Quellen im Projekt und übernimm die Änderung erneut.
