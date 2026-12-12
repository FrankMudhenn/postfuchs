# PostFuchs hinter einem Vorschalt-Dienst betreiben

Ein Vorschalt-Dienst, auch Reverse Proxy genannt, nimmt die Anfragen deiner Geräte entgegen und leitet sie an PostFuchs weiter. Damit kannst du PostFuchs im Heimnetz über eine https-Adresse öffnen. Die Verbindung vom Gerät zum Vorschalt-Dienst ist dann verschlüsselt. Die Verbindung vom Vorschalt-Dienst zu PostFuchs läuft über http.

Trage den KI-Schlüssel über die HTTPS-Adresse ein. Sobald ein Vorschalt-Dienst eingetragen ist, verlangt PostFuchs standardmäßig https, auch direkt am Server unter `http://localhost:3000` (siehe `POSTFUCHS_HTTPS_ONLY` unten). Bei unverschlüsseltem Zugriff aus dem Heimnetz warnt PostFuchs direkt am Schlüsselfeld. Wer die HTTP-Verbindung mitliest, kann den Schlüssel beim Speichern sehen.

## PostFuchs einstellen

**`POSTFUCHS_TRUSTED_PROXIES`** enthält die festen IP-Adressen der Vorschalt-Dienste, denen PostFuchs vertraut. Verwende die Adresse, von der die Anfragen bei PostFuchs ankommen. Läuft PostFuchs in Docker, kann das statt der Adresse des Vorschalt-Dienstes eine Adresse von Docker selbst sein. Im Zweifel steht die Adresse in der Warnung im Log (siehe unten).

**Vorsicht bei einer Adresse von Docker:** Bei manchen Docker-Einrichtungen (etwa ohne Administratorrechte oder mit Podman) kommen _alle_ Anfragen von dieser Adresse, auch die direkten Anfragen der Geräte. Trägst du sie ein, vertraut PostFuchs jedem Gerät, das den Port von PostFuchs erreicht: Es könnte sich eine beliebige Adresse geben und so die Anmeldebremse umgehen. Mach deshalb vorher die Gegenprobe: Starte PostFuchs neu und ruf es, bevor irgendetwas über den Vorschalt-Dienst kommt, von einem anderen Gerät direkt auf (ohne Vorschalt-Dienst). Schick dabei eine Kopfzeile mit, etwa `curl -H "X-Forwarded-For: 192.0.2.99" http://<server>:3000/api/status`. PostFuchs schreibt jeden Absender nur einmal je Start ins Log; deshalb der Neustart vorher. In der Warnung im Log muss dann die Adresse dieses Geräts stehen. Steht dort die Docker-Adresse oder kommt keine Warnung, trag die Docker-Adresse nicht ein, sondern sorge zuerst dafür, dass Docker die echten Absender durchreicht oder dass nur der Vorschalt-Dienst den Port erreicht. Mehrere Einträge trennst du mit Kommas. Du kannst einzelne IPv4- und IPv6-Adressen oder Netze mit Präfixlänge eintragen, zum Beispiel `192.0.2.5,198.51.100.0/28`. Eine leere Einstellung vertraut keinem Vorschalt-Dienst.

Trag nur die Adresse deines Vorschalt-Dienstes ein. Wenn mehrere Vorschalt-Dienste einen Adressbereich brauchen, beschränke ihn auf deren Adressen. Trag nie das Netz deiner Geräte ein. Ein Gerät in einem eingetragenen Netz kann sonst eine falsche Adresse vortäuschen.

PostFuchs lehnt ungültige IP-Adressen, Rechnernamen und Abkürzungen wie `loopback` oder `uniquelocal` ab. Auch `true`, `*`, leere Einträge zwischen oder neben Kommas und mehrere Adressen ohne Komma sind ungültig. Bei Netzen sind `/0`, zu große Präfixlängen, Präfixlängen mit einer führenden Null und ausgeschriebene Netzmasken ungültig. IPv6-Adressen mit einem Schnittstellenzusatz wie `%eth0` sind ebenfalls ungültig. IPv4-Adressen schreibst du als IPv4 (`192.0.2.5`), nicht in IPv6-Schreibweise (`::ffff:192.0.2.5` oder `::192.0.2.5`); IPv6-Einträge mit einem Punkt und solche, die den Bereich `::ffff:0:0/96` berühren (etwa `::/1`), lehnt PostFuchs ab, weil sie sonst jedem IPv4-Absender vertrauen könnten.

**`POSTFUCHS_HTTPS_ONLY`** kann `an` oder `aus` sein. Ist die Einstellung leer oder fehlt sie, gilt `an`, sobald du einen Vorschalt-Dienst eingetragen hast. Ohne Eintrag gilt `aus`.

- Bei `an` zeigt PostFuchs für Seitenaufrufe ohne https eine Hinweisseite. Unter `/api` liefert PostFuchs den Hinweis als JSON mit Status 400. `GET /api/status` bleibt für die Gesundheitsprüfung auch über http erreichbar.
- Nutze `aus` für die Übergangszeit, wenn Geräte PostFuchs noch direkt über http öffnen. Bei einer Anmeldung über http können Passwort und Anmelde-Cookie im Netz mitgelesen werden. Die angemeldete Oberfläche warnt bei http-Adressen außerhalb des eigenen Geräts (z. B. `localhost` ist ausgenommen).
- Mit `an` ohne eingetragenen Vorschalt-Dienst startet PostFuchs nicht.

Bei Docker kannst du beide Variablen in `.env` setzen. Alternativ trägst du sie beim Dienst `postfuchs` unter `environment` in `docker-compose.yml` ein.

## Vorschalt-Dienst einstellen

- Setze `X-Forwarded-For` auf die Adresse des Geräts, `X-Forwarded-Proto` auf das Protokoll der Verbindung zum Gerät und `X-Forwarded-Host` auf den Namen, über den das Gerät PostFuchs aufruft. Überschreibe dabei Werte, die das Gerät selbst mitgeschickt hat.
- Gib Antworten von PostFuchs unverändert weiter. Dazu gehören die Kopfzeilen `Content-Security-Policy` und `X-Frame-Options`, mit denen PostFuchs das Einbetten der Oberfläche verhindert. Das gilt auch für die JSON-Antworten mit Status 401 oder 403 unter `/api`. Die Oberfläche braucht diese Antworten für die [Anmeldung](architektur.md#anmeldung).
- Leite http-Aufrufe an die https-Adresse um.

### Beispiel mit Caddy

In diesem Beispiel öffnen die Geräte `https://postfuchs.example`. Der Name muss im Heimnetz auf Caddy zeigen. Caddy leitet Anfragen an PostFuchs unter `192.0.2.20:3000` weiter. Wenn die Anfragen bei PostFuchs von `192.0.2.5` ankommen, trag diese Adresse in `POSTFUCHS_TRUSTED_PROXIES` ein.

```caddyfile
postfuchs.example {
    tls internal
    reverse_proxy 192.0.2.20:3000
}
```

Caddy setzt die drei Kopfzeilen von selbst und leitet http auf https um. Mit `tls internal` stellt Caddy das Zertifikat selbst aus. Damit die Geräte die https-Adresse öffnen können, müssen sie der internen Zertifizierungsstelle von Caddy vertrauen.

### Caddy auf demselben Server

PostFuchs läuft schon in Docker nach [PostFuchs selbst betreiben](betrieb.md). Du richtest Caddy unter Debian oder Ubuntu direkt auf demselben Server ein. Ersetze in allen Schritten `192.0.2.20` durch die feste Adresse deines Servers und `postfuchs.example` durch deinen Namen im Heimnetz. Führe die `docker compose`-Befehle im Ordner `postfuchs` aus.

1. **Caddy installieren.** Auf dem Server müssen die Ports 80 und 443 frei sein. Gib beide im Router nie nach außen frei. Folge der [offiziellen Caddy-Anleitung für Debian und Ubuntu](https://caddyserver.com/docs/install#debian-ubuntu-raspbian).

   **Geklappt, wenn** `systemctl status caddy` beim Dienst `caddy` „active (running)“ zeigt.

2. **Den Namen im Heimnetz eintragen.** Lege am Router oder am Namensserver (DNS) deines Heimnetzes einen Eintrag an, der `postfuchs.example` auf `192.0.2.20` zeigt. Kann dein Router das nicht, trage auf jedem Gerät `192.0.2.20 postfuchs.example` in die hosts-Datei ein. Unter Linux und macOS ist das `/etc/hosts`, unter Windows `C:\Windows\System32\drivers\etc\hosts`. Am Handy geht das in der Regel nicht.

   **Geklappt, wenn** `ping postfuchs.example` auf einem Gerät im Heimnetz die feste Adresse des Servers anzeigt.

3. **Caddy einstellen.** Öffne die Datei mit `sudo nano /etc/caddy/Caddyfile`. Ersetze den vorhandenen Beispielinhalt vollständig durch den folgenden Block.

   ```caddyfile
   postfuchs.example {
       tls internal
       reverse_proxy 127.0.0.1:3000
   }
   ```

   Hast du in `POSTFUCHS_WEB_PUBLISH` einen anderen Port eingestellt, setze ihn hier statt `3000` ein. Speichere die Datei und führe `sudo systemctl reload caddy` aus.

   **Geklappt, wenn** der Befehl ohne Fehler endet und Caddy weiter „active (running)“ ist.

4. **Den PostFuchs-Port auf den Server beschränken.** Dafür brauchst du Docker 28 oder neuer (`docker version`, bei „Server“ die Zeile „Version“): Bei älteren Fassungen können Geräte im selben Netz auch einen auf `127.0.0.1` beschränkten Port erreichen. Aktualisiere Docker dann zuerst. Setze in `.env` die Zeile `POSTFUCHS_WEB_PUBLISH=127.0.0.1:3000`. Verwende bei einem anderen Port dieselbe Zahl wie in Schritt 3. Führe `docker compose up -d` aus.

   **Geklappt, wenn** `http://192.0.2.20:3000` von einem anderen Gerät im Heimnetz nicht mehr aufgeht. Prüfe bei einem anderen Port die Adresse mit diesem Port.

5. **Das Stammzertifikat auf den Geräten einrichten.** Es liegt bei dieser Installation auf dem Server unter `/var/lib/caddy/.local/share/caddy/pki/authorities/local/root.crt`. Mit `sudo` kannst du es lesen und kopieren. Kopiere nur `root.crt` auf die Geräte, nie die `.key`-Datei daneben. Richte das Zertifikat auf jedem Gerät als vertrauenswürdig ein. Die Bedienung hängt vom Betriebssystem ab. Siehe [Caddy-Anleitung zu HTTPS im Heimnetz](https://caddyserver.com/docs/automatic-https#local-https).

   **Geklappt, wenn** das Stammzertifikat auf dem Gerät als vertrauenswürdig geführt wird.

6. **Die Absender-Adresse herausfinden.** Solange in `POSTFUCHS_TRUSTED_PROXIES` nichts eingetragen ist, öffne `https://postfuchs.example` einmal von einem Gerät im Heimnetz. Lies die Warnung mit `docker compose logs postfuchs | grep X-Forwarded`. Sie beginnt mit „X-Forwarded-Kopfzeilen von einem Absender ignoriert, …“. PostFuchs schreibt sie je Absender nur einmal pro Start.

   **Geklappt, wenn** du in der Warnung das Feld `"sender"` mit der Absender-Adresse siehst. Bei Docker steht dort meist eine Adresse aus dem Docker-Netz. `127.0.0.1` in der Caddyfile ist die Zieladresse von Caddy. Nach der Prüfung in Schritt 4 können nur noch Programme auf dem Server den Port direkt erreichen. Dann darfst du hier auch die Docker-Adresse eintragen. Siehe „Vorsicht bei einer Adresse von Docker“ unter [PostFuchs einstellen](#postfuchs-einstellen).

7. **Die Absender-Adresse eintragen.** Setze in `.env` `POSTFUCHS_TRUSTED_PROXIES=<Adresse>` mit der Adresse aus Schritt 6. Führe `docker compose up -d` aus.

   **Geklappt, wenn** `https://postfuchs.example` die Anmeldung ohne Zertifikatswarnung zeigt. Melde dich an. Unter „Einstellungen“ → „Systemstatus“ steht im „Überblick“ bei „Vorschalt-Dienst“ kein „Angaben ignoriert“ mehr.

Nach `docker compose down` und einem neuen Start kann Docker ein anderes Netz vergeben. Dann kann sich die Absender-Adresse ändern. Nutze in diesem Fall den [Rückweg](#wenn-etwas-falsch-eingestellt-ist).

## Wenn etwas falsch eingestellt ist

**Beim Aufruf über https erscheint eine Hinweisseite.** Bei einer falschen Adresse in `POSTFUCHS_TRUSTED_PROXIES` und eingeschaltetem „nur https“ zeigt PostFuchs auch über https die folgende Meldung.

> PostFuchs ist nur über https erreichbar. Bitte öffne PostFuchs über seine https-Adresse.
>
> Siehst du diese Seite, obwohl die Adresse mit https beginnt, ist der Vorschalt-Dienst bei PostFuchs nicht eingetragen (POSTFUCHS_TRUSTED_PROXIES).

**PostFuchs startet nicht.** Prüfe mit `docker compose logs postfuchs`, ob die Fehlermeldung zu `POSTFUCHS_TRUSTED_PROXIES` erscheint. Sie beginnt mit „POSTFUCHS_TRUSTED_PROXIES muss eine Liste fester IP-Adressen oder Netze sein, durch Kommas getrennt“. Auch dann helfen die folgenden Schritte.

1. Entferne in `.env` die Zeile `POSTFUCHS_TRUSTED_PROXIES` oder setze ein `#` davor. Falls `POSTFUCHS_HTTPS_ONLY=an` eingetragen ist, entferne auch diese Zeile oder setze ein `#` davor. Ohne eingetragenen Vorschalt-Dienst startet PostFuchs mit `an` nicht. Hast du die Werte in `docker-compose.yml` eingetragen, entferne sie dort.
2. Führe `docker compose up -d` aus. Ein `docker compose restart` übernimmt die Änderungen in `.env` nicht.
3. Öffne die https-Adresse über den Vorschalt-Dienst einmal von einem Gerät im Heimnetz.
4. Lies mit `docker compose logs postfuchs | grep X-Forwarded` die Warnung. Bei `"sender"` steht die Adresse für den Eintrag. Beachte bei einer Docker-Adresse die [Gegenprobe](#postfuchs-einstellen) oder die Beschränkung auf den Server wie im [Caddy-Beispiel](#caddy-auf-demselben-server).
5. Trag die richtige Adresse in `.env` bei `POSTFUCHS_TRUSTED_PROXIES` ein und führe `docker compose up -d` aus. Ohne eigene Einstellung für `POSTFUCHS_HTTPS_ONLY` gilt jetzt wieder `an`.

   **Geklappt, wenn** die https-Adresse die Anmeldung zeigt und nach der Anmeldung unter „Einstellungen“ → „Systemstatus“ kein „Angaben ignoriert“ mehr steht.

Zwischen Punkt 1 und Punkt 5 ist kein Vorschalt-Dienst eingetragen (siehe den nächsten Absatz). Melde dich deshalb erst nach der Korrektur wieder an.

**Der Vorschalt-Dienst ist gar nicht eingetragen.** PostFuchs läuft dann ohne Hinweisseite weiter, aber „nur https“ ist aus, das Anmelde-Cookie bekommt kein `Secure`, und die Anmeldebremse zählt alle Geräte hinter dem Dienst gemeinsam. Du erkennst es am Hinweis „Angaben ignoriert“ bei „Vorschalt-Dienst“ im Systemstatus und an der Warnung im Log.

**Das eingetragene Netz ist zu breit.** Geräte in diesem Netz können eine andere Geräteadresse oder eine https-Verbindung vortäuschen.

Auch eine direkte Anfrage mit solchen Kopfzeilen löst den Hinweis aus, zum Beispiel die Gegenprobe oben. Prüfe anhand der Adresse im Log, ob die Anfrage wirklich vom Vorschalt-Dienst kam. Der Hinweis verschwindet, wenn einen Tag lang keine solche Anfrage mehr kam.

Die Anmeldung an der alten http-Adresse und die Anmeldung am neuen https-Namen sind getrennt. Der Browser speichert die Cookies je Rechnername oder IP-Adresse. Melde dich unter dem neuen Namen einmal neu an.
