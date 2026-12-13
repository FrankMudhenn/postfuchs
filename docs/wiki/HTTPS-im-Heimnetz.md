[Inhalt](Home.md) · [English](HTTPS-at-home.md)

# PostFuchs im Heimnetz über HTTPS öffnen

Wenn du dich am Handy oder einem zweiten Rechner anmeldest, nutze HTTPS, bevor du ein Passwort, den Einrichtungscode oder einen KI-Schlüssel eingibst. Ein Vorschalt-Dienst (Reverse Proxy) verschlüsselt die Verbindung vom Browser zum Server. Gib im Router keine Ports fürs Internet frei.

## Caddy auf demselben Server

Dieses Beispiel setzt [PostFuchs mit Docker](Installation-mit-Docker.md) und Caddy auf demselben Debian- oder Ubuntu-Rechner voraus. Installiere Caddy direkt auf dem Server. Wähle im Heimnetz einen Namen für den Server. Ersetze `postfuchs.example` im Beispiel durch diesen Namen und `192.0.2.20` durch die feste Adresse deines Servers.

1. Prüfe mit `docker version` die Version unter **Server**. Für die Beschränkung auf den Server brauchst du [Docker 28 oder neuer](https://docs.docker.com/engine/network/port-publishing/). In älteren Versionen können andere Geräte im selben Netz einen an `127.0.0.1` gebundenen Port erreichen.
2. Trage den Namen im lokalen DNS so ein, dass er auf die Serveradresse zeigt. [Installiere Caddy](https://caddyserver.com/docs/install#debian-ubuntu-raspbian). Auf dem Server müssen die Ports 80 und 443 für Caddy frei sein.
3. Setze im Ordner `postfuchs` in `.env` die Zeile `POSTFUCHS_WEB_PUBLISH=127.0.0.1:3000` und führe `docker compose up -d` aus. **Prüfe von einem anderen Gerät**, dass `http://192.0.2.20:3000` nicht mehr erreichbar ist. Ist der Port noch offen, kläre das vor dem nächsten Schritt.

Trage in `/etc/caddy/Caddyfile` diesen Block ein. Behalte vorhandene Einträge für andere Dienste bei. Wenn du einen anderen Port verwendest, passe ihn in Schritt 3 und im Block an.

```caddyfile
postfuchs.example {
    tls internal
    reverse_proxy 127.0.0.1:3000
}
```

Lade die Konfiguration mit `sudo systemctl reload caddy` neu. Übertrage das öffentliche [Stammzertifikat von Caddy](https://caddyserver.com/docs/running#local-https-with-systemd) aus `/var/lib/caddy/.local/share/caddy/pki/authorities/local/root.crt` über einen vertrauenswürdigen Weg auf deine Geräte. Richte es dort bei Bedarf auch im Browser als vertrauenswürdig ein. Die private Schlüsseldatei bleibt auf dem Server.

## PostFuchs den Vorschalt-Dienst mitteilen

1. Lass `POSTFUCHS_TRUSTED_PROXIES` zunächst leer. Öffne `https://postfuchs.example` auf dem zweiten Gerät. Kläre Zertifikatswarnungen, bevor du fortfährst. Melde dich noch nicht an.
2. Lies im Projektordner mit `docker compose logs postfuchs | grep X-Forwarded` die Warnung zu deinem Aufruf. Im Feld `"sender"` steht die Adresse, von der die Anfrage bei PostFuchs ankommt. Sie kann zu Docker gehören. Verwende sie nur, wenn der direkte Zugriff wie in Schritt 3 gesperrt ist. Gib niemals das ganze Heimnetz als vertrauenswürdig an.
3. Setze in `.env` den Eintrag `POSTFUCHS_TRUSTED_PROXIES=<Adresse>` mit dieser einzelnen Adresse. Übernimm die Änderung mit `docker compose up -d`. Ein Neustart allein liest geänderte Einstellungen nicht ein.
4. Öffne die HTTPS-Adresse erneut. Prüfe nach der Anmeldung unter **Einstellungen** → **Systemstatus** beim **Vorschalt-Dienst**, ob die Meldung **Angaben ignoriert** ausbleibt.

Wenn PostFuchs trotz HTTPS eine Hinweisseite zeigt, prüfe die Absenderadresse erneut. Sie kann sich ändern, wenn Docker das Netz neu anlegt. Die [ausführliche Anleitung](https://github.com/FrankMudhenn/postfuchs/blob/main/docs/betrieb-hinter-proxy.md) erklärt den Rückweg und den Betrieb mit einem getrennten Vorschalt-Dienst.

---

[Inhalt](Home.md) · [Erste Schritte](Erste-Schritte.md)
