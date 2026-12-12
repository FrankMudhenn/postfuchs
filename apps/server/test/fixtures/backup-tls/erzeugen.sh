#!/bin/sh
# Creates the invented test certificates for the WebDAV and FTP backup tests.
# Run in this folder; needs OpenSSL 3.4 or newer (for -not_before/-not_after).
set -eu
ec="-newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes"
san="subjectAltName=DNS:nas.example,IP:127.0.0.1"
# Test certificate authority.
openssl req -x509 $ec -keyout ca-key.pem -out ca.pem -days 7300 -subj "/CN=PostFuchs Test-CA" \
  -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign"
# Valid through the test authority for nas.example and 127.0.0.1.
openssl req $ec -keyout gueltig-key.pem -out gueltig.csr -subj "/CN=nas.example"
openssl x509 -req -in gueltig.csr -CA ca.pem -CAkey ca-key.pem -out gueltig.pem -days 7300 -extfile /dev/stdin <<X
$san
X
# Signed by the test authority, but long expired.
openssl req $ec -keyout abgelaufen-key.pem -out abgelaufen.csr -subj "/CN=nas.example"
openssl x509 -req -in abgelaufen.csr -CA ca.pem -CAkey ca-key.pem -out abgelaufen.pem \
  -not_before 20200101000000Z -not_after 20210101000000Z -extfile /dev/stdin <<X
$san
X
# Two self-signed certificates, as a NAS makes them.
openssl req -x509 $ec -keyout selbst-key.pem -out selbst.pem -days 7300 -subj "/CN=nas.example" -addext "$san"
openssl req -x509 $ec -keyout anderes-key.pem -out anderes.pem -days 7300 -subj "/CN=nas.example" -addext "$san"
rm -f gueltig.csr abgelaufen.csr ca-key.pem
for name in gueltig abgelaufen selbst anderes; do
  openssl x509 -in $name.pem -noout -fingerprint -sha256 | sed "s/^.*=/$name: /"
done
