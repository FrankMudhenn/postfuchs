# Hinweise für Coding-Agenten

Die Regeln für die Arbeit am Code (Befehle, Tests, Regeln für Code und Oberfläche) stehen in `CLAUDE.md`. Sie gelten für jeden Agenten. Diese Datei ergänzt die Regeln für die Sandbox.

## Regeln für die Sandbox

- **Browser nur über Playwright (`npm run test:e2e`) und nur ohne Fenster starten.** In der Codex-Sandbox gilt das nur, wenn der Auftrag ausdrücklich die Netzfreigabe setzt (`-c sandbox_workspace_write.network_access=true`, dazu das Verzeichnis der Platzdateien als `writable_roots`, siehe `docs/browser-tests.md`). Ohne sie bricht der Lauf mit einer Meldung ab. Direkt gestartete Browser bleiben verboten. Die Netzfreigabe gibt vollen Internetzugang, und die Sandbox kann alles lesen, was das Benutzerkonto lesen darf; sie ist deshalb nur für Aufträge zum Schreiben oder Reparieren von Browser-Tests und nur in Arbeitsverzeichnissen ohne Zugangsdaten zulässig (siehe `docs/browser-tests.md`).
- **Keine Container starten** (kein `podman`, kein `docker`): Auch das scheitert in der Sandbox und löst Warnungen auf dem Rechner aus.
- **Keine Zugangsdaten** lesen, schreiben oder ausgeben, auch keine `.env`-Dateien.
- **Keinen KI-Anbieter aufrufen** (Anthropic, OpenAI).
- **Nichts außerhalb des Arbeitsverzeichnisses ändern** und nichts auf dem System installieren. Temporäre Dateien nur in das Verzeichnis aus `TMPDIR`, nie nach `/tmp`.

Brauchst du für eine Prüfung etwas davon, schreib in dein Ergebnis, was du nicht prüfen konntest.
