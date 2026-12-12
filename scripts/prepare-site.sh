#!/usr/bin/env bash
# From the repository root, build a static copy of the checked-out commit.
# Create a new directory so a failed run cannot overwrite a live site.
set -euo pipefail
target=${1:?Bitte einen neuen Zielordner angeben}
mkdir -- "$target"
git archive HEAD:site | tar -xf - -C "$target"

# Relative links in the two guides refer to files in the repository.
guide() {
  git show "HEAD:$1" | sed -E 's#\]\((docs/[^)]+|\.env\.example)\)#](https://github.com/FrankMudhenn/postfuchs/blob/main/\1)#g' >"$2/llms.txt"
  test -s "$2/index.html"
  grep -Fq '](https://github.com/FrankMudhenn/postfuchs/blob/main/docs/betrieb.md)' "$2/llms.txt"
  if grep -qE '\]\((docs/|\.env\.example\))' "$2/llms.txt"; then
    echo "Verweis in $2/llms.txt zeigt noch auf eine Datei außerhalb der Webseite." >&2
    exit 1
  fi
}
test -s "$target/style.css"
guide llms.txt "$target"
guide llms.en.txt "$target/en"
