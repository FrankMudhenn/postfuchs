Diese Zertifikate und Schlüssel sind erfunden und nur für die Tests der Sicherung per WebDAV und FTP bestimmt. `erzeugen.sh` hat sie erzeugt; der Schlüssel der Test-Zertifizierungsstelle wurde danach gelöscht.

| Datei | Art | SHA-256-Fingerabdruck |
|---|---|---|
| `ca.pem` | Test-Zertifizierungsstelle | |
| `gueltig.pem` | von der Test-Stelle für `nas.example` und `127.0.0.1`, gültig bis 2046 | `E3:10:A3:47:62:60:38:BD:F7:9A:3E:F7:E3:A9:8E:10:FF:56:86:AC:C8:51:B3:F7:7A:78:57:C0:2A:4B:08:24` |
| `abgelaufen.pem` | von der Test-Stelle, abgelaufen 2021 | `B0:FB:62:B4:FD:D4:F7:1A:8A:AB:0F:3A:90:FB:89:41:1A:82:56:ED:CF:DC:F9:DF:F0:6A:A1:B6:D1:51:9E:AF` |
| `selbst.pem` | selbst ausgestellt | `04:69:8C:C0:60:27:8E:35:7A:66:B2:F6:72:2F:81:A9:50:B7:75:07:56:17:43:0E:9F:67:71:AF:40:41:FB:A9` |
| `anderes.pem` | selbst ausgestellt, ein zweites Gerät | `98:1E:D0:D9:6E:7B:7B:1F:81:64:FE:ED:F6:ED:98:97:1C:39:73:86:ED:E8:DA:9C:F1:76:D1:FA:9A:10:41:B3` |
