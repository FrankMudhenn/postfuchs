[Inhalt](Home.md) · [English](AI-and-costs.md)

# KI einrichten und Kosten im Blick behalten

Zum Einlesen, Durchsuchen und Ablegen brauchst du keinen KI-Schlüssel. Wenn du eine Analyse startest, kann PostFuchs unter anderem Absender, Kurzfassung, Fristen, Aufgaben und Zahlungen ergänzen. Prüfe das Ergebnis immer am Brief.

**Was geht nach draußen?** Der gewählte Anbieter bekommt die durchsuchbare PDF mit Seitenbildern und erkanntem Text. Hinzu kommen die Namen der Ordner, in die PostFuchs selbst ablegen darf. Deine Notizen und andere Briefe werden nicht mitgeschickt. [Private Briefe](Private-Briefe.md) sind ausgeschlossen.

## Zuerst entscheiden, wann Briefe verschickt werden

Öffne **Einstellungen** → **KI-Anbieter** → **Wann Briefe an die KI gehen**. Die Auswahl gilt für den ganzen Haushalt.

- **Du möchtest jeden Brief einzeln prüfen.** Schalte **Briefe automatisch analysieren** vor dem Hinterlegen eines Schlüssels aus. Warte auf die Bestätigung. Bereits per Klick freigegebene Briefe behalten ihre Freigabe und laufende Analysen gehen zu Ende.
- **Du möchtest Zeit zum Aussortieren.** Speichere unter **Wartezeit vor der Analyse (Minuten)** etwa `60`. Sie zählt ab Eingang des Briefs, auch wenn die Automatik noch aus ist. Änderst du die Wartezeit, betrifft das auch wartende Briefe.
- **Du möchtest die Automatik nutzen.** Sie ist anfangs an. Bei voreingestellten **0 Minuten** können Briefe direkt nach der Texterkennung hinausgehen, sobald ein Schlüssel da ist. Beim Wiedereinschalten zeigt PostFuchs bei wartenden Briefen, wie viele sofort und später anstehen. Prüfe das vor **Einschalten**. Auch Altbestand kann dabei sein.

## Einen Anbieter einrichten

1. Wähle unter **Anbieter und Modell** Anthropic oder OpenAI und ein passendes Modell. Ist der Anbieter nicht erreichbar, weicht PostFuchs nicht zum anderen aus.
2. Erstelle beim gewählten Anbieter einen eigenen API-Schlüssel für PostFuchs. Gib ihn nur in deiner PostFuchs-Oberfläche über HTTPS oder direkt am Server ein und wähle **Schlüssel speichern**. Teile ihn nie im Chat. PostFuchs zeigt danach nur die letzten vier Zeichen.
3. **Verbindung prüfen** fragt beim Anbieter die Modellangaben ab, ohne einen Brief zu senden. Ob das Guthaben ausreicht, zeigt erst die erste Analyse.

## Einen Brief freigeben

| Was möchtest du tun? | Wo geht das? |
| --- | --- |
| Einen wartenden Brief auswerten | Am Brief unter **Status** auf **Analysieren** oder bei laufender Wartezeit auf **Jetzt analysieren** klicken. |
| Mehrere wartende Briefe auswerten | In der **Ablage** die Briefe anhaken, die Auswahl im **Korb** prüfen und **Analysieren** wählen. Bereits ausgewertete Briefe werden dabei übersprungen. |
| Die Auswertung wiederholen | Am Brief **Neu analysieren** wählen. Prüfe den angezeigten Anbieter. Bei unklarer oder geänderter Auswahl lade neu, bevor du bestätigst. Eigene Korrekturen bleiben erhalten. |

Entscheidend ist der **beim Versand** gewählte Anbieter. Ändert jemand die Auswahl nach deiner Freigabe, kann der Brief zum neuen Anbieter gehen. Ein Wechsel allein löst keine neue Analyse fertiger Briefe aus.

## Was kostet das?

Der Anbieter berechnet die Analysen über dein Konto. Auch eine Wiederholung kann Geld kosten. Unter **Geschätzte Kosten der Analyse** siehst du die Monatswerte je Anbieter in US-Dollar. Die Schätzung nutzt den gemeldeten Verbrauch und eine Preisliste. Fehlen Preise, steht dort **unbekannt** oder **mindestens**. Maßgeblich ist die Abrechnung beim Anbieter.

Bei **Analyse angehalten** prüfe erst den [Grund für die Unterbrechung](Hilfe.md).

---

[Inhalt](Home.md) · [Konten verwalten und Passwörter ändern](Haushalt.md)
