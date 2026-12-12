Dieses selbstsignierte Zertifikat ist erfunden und nur für die CalDAV-Tests bestimmt.
Zertifikat und Schlüssel wurden mit folgendem Befehl erzeugt:
`openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -keyout key.pem -out cert.pem -days 7300 -subj "/CN=caldav.example" -addext "subjectAltName=DNS:caldav.example,DNS:other.caldav.example,DNS:p1.example"`
