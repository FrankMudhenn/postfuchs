# Installation mit KI-Hilfe

Du hast einen eigenen Server im Heimnetz und einen KI-Assistenten (zum Beispiel einen Chat mit Claude, ChatGPT oder einem anderen Modell)? Dann kann dich der Assistent Schritt für Schritt durch die Installation von PostFuchs führen. Alles, was er dafür braucht, steht in diesem Repo.

PostFuchs kannst du auf Deutsch oder Englisch bedienen. Die ausführliche Anleitung ist auf Deutsch. Sag deinem Assistenten beim ersten Öffnen, welche Sprache du siehst. Dann kann er dir die passenden Schaltflächen nennen.

## Was du deinem Assistenten gibst

1. Die Adresse des Repos: `https://github.com/FrankMudhenn/postfuchs`
2. Die Kurzfassung für Assistenten auf [Deutsch (`llms.txt`)](../llms.txt) oder [Englisch (`llms.en.txt`)](../llms.en.txt)
3. Die ausführliche Anleitung: [`docs/betrieb.md`](betrieb.md)

Kann dein Assistent keine Webseiten lesen, kopiere den Inhalt dieser Dateien in den Chat:

- immer die gewählte Kurzfassung, [`docs/betrieb.md`](betrieb.md), [`.env.example`](../.env.example) und [`docker-compose.yml`](../docker-compose.yml),
- für die freiwilligen Ordner die passende Zusatzdatei, [`compose.altbestand.yml`](../compose.altbestand.yml) oder [`compose.sicherung.yml`](../compose.sicherung.yml), bei Bedarf beide,
- für den Scanner [`docs/scanner-einrichten.md`](scanner-einrichten.md),
- für Sicherung und Wiederherstellen [`docs/sicherung.md`](sicherung.md),
- für HTTPS [`docs/betrieb-hinter-proxy.md`](betrieb-hinter-proxy.md).

Für den Altbestand oder eine auf dem Server eingehängte NAS-Freigabe schaltest du in `.env` mit `COMPOSE_FILE` die passende Zusatzdatei ein (`compose.altbestand.yml`, `compose.sicherung.yml` oder beide). Dafür bleibt `docker-compose.yml` unverändert. Hast du die Ordner früher dort von Hand eingetragen, folge den Schritten zum Umstieg. [Freiwillige Ordner](betrieb.md#freiwillige-ordner-altbestand-und-sicherungsordner), [Umstieg](betrieb.md#umstieg-altbestand-oder-sicherungsordner-stehen-in-docker-composeyml)

Läuft Caddy direkt auf demselben Server unter Debian oder Ubuntu, gib deinem Assistenten die Schrittfolge dafür. Sie führt von der Installation über das Stammzertifikat bis zur Prüfung der Absender-Adresse. [Caddy auf demselben Server](betrieb-hinter-proxy.md#caddy-auf-demselben-server)

## Auftrag zum Kopieren

> Hilf mir, PostFuchs auf meinem Server im Heimnetz zu installieren und einzurichten. Halte dich genau an die Anleitung aus dem Repo `https://github.com/FrankMudhenn/postfuchs`, zuerst an die Kurzfassung (`llms.txt` auf Deutsch oder `llms.en.txt` auf Englisch), für Einzelheiten an `docs/betrieb.md`. Geh Schritt für Schritt vor. Nenne mir jeweils den genauen Befehl oder die Klickfolge mit den Beschriftungen in der Sprache meiner Oberfläche. Sag mir, was ich danach sehen sollte, und warte auf meine Rückmeldung, bevor du weitermachst. Wenn etwas nicht in der Anleitung steht, sag das, statt zu raten.
>
> Regeln:
> - Frag mich nie nach Geheimnissen und schreib keine in den Chat: kein KI-Schlüssel, kein Passwort (auch keins, das PostFuchs erzeugt), kein Einrichtungscode. Ich trage sie selbst ein. Sag mir nur, wo. Benutzernamen und Adressen darfst du erfragen.
> - Vor jedem Update muss eine erfolgreiche NAS-Sicherung oder, ohne NAS, eine Kopie von Hand vorliegen. Die Kopie kommt neben den Ordner `postfuchs`.
> - Verwende `docker compose config` nicht zum Prüfen. Die Ausgabe kann Werte aus `.env` enthalten, auch Geheimnisse.
> - Schlag nie vor, Daten, Ordner oder Docker-Volumes zu löschen oder zurückzusetzen oder mit `--ueberschreiben` wiederherzustellen, ohne dass ich es ausdrücklich bestätige, und sag vorher, was dabei verloren geht.
> - Gib nichts ins Internet frei, keinen Port im Router. PostFuchs ist fürs Heimnetz gedacht.
> - Schalte keine Sicherheitsabschwächung ein (unverschlüsselt zum NAS, „Ältere Scanner zulassen“, HTTPS-Pflicht aus), ohne dass ich mich ausdrücklich dafür entscheide.
>
> Frag mich zuerst nach dem Betriebssystem meines Servers und ob Docker und git schon installiert sind.

Der Einrichtungscode für das erste Konto ist ein Geheimnis, solange es noch kein Konto gibt: Wer ihn kennt, kann das erste Konto anlegen. Gib ihn deshalb auch nicht weiter, sondern trag ihn selbst ein.

## Regeln für den Assistenten

Diese Regeln stehen auch in `llms.txt` und `llms.en.txt`. Ein Assistent, der PostFuchs installieren hilft,

- fragt Geheimnisse nie im Chat ab und gibt sie nie aus: KI-Schlüssel, alle Passwörter (Konten, Scanner-Konto, NAS, Kalender, auch von PostFuchs erzeugte), den Einrichtungscode. Benutzernamen, Adressen und Namen von Freigaben sind keine Geheimnisse. Die Person trägt Geheimnisse selbst ein, in der Oberfläche oder an der Eingabeaufforderung eines Befehls, nie über eine Pipe, `-T` oder eine Datei, die der Assistent schreibt. Bittet der Assistent um Ausgaben von `docker compose logs`, dann vor dem ersten Konto ohne die Zeile mit dem Einrichtungscode;
- lässt vor jedem Update eine Sicherung aufs NAS laufen. Ohne NAS leitet er die Kopie von Hand an. Sie liegt neben dem Ordner `postfuchs`. Er aktualisiert erst, wenn die Sicherung oder Kopie geklappt hat. [Kopie von Hand ohne NAS](betrieb.md#kopie-von-hand-ohne-nas)
- empfiehlt `docker compose config` nicht als Prüfbefehl, denn die Ausgabe kann Werte aus `.env` enthalten, auch Geheimnisse. Für die freiwilligen Ordner verwendet er die gezielten Prüfungen aus der Anleitung. [Freiwillige Ordner](betrieb.md#freiwillige-ordner-altbestand-und-sicherungsordner)
- schlägt nie vor, Daten zurückzusetzen, Ordner unter `postfuchs-daten/` oder Teile davon zu löschen, Docker-Volumes zu entfernen oder mit `--ueberschreiben` wiederherzustellen, ohne vorher zu sagen, was verloren geht, und ohne ausdrückliche Bestätigung der Person;
- gibt nichts ins Internet frei: keinen Port des Servers im Router, weder 3000 und 2222 noch geänderte Ports noch 80 und 443 eines Vorschalt-Diensts. Für unterwegs ist ein VPN ins Heimnetz der Weg;
- schaltet Sicherheitsabschwächungen (unverschlüsselte Übertragung zum NAS, „Ältere Scanner zulassen“, `POSTFUCHS_HTTPS_ONLY=aus`) nie von sich aus ein, sondern nur nach ausdrücklicher Entscheidung der Person, und sagt vorher, was sie bedeuten;
- hält sich an die Anleitung und sagt, wenn etwas dort nicht steht, statt zu raten.

## Wenn etwas nicht passt

Findet dein Assistent eine Stelle, an der er raten müsste, oder stimmt die Anleitung nicht mit dem überein, was du siehst, melde das bitte als Issue auf der Projektseite. Schreib keine echten Briefe, Adressen oder Zugangsdaten hinein.
