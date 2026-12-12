#!/usr/bin/env bash
# From the repository root, build a static copy of the checked-out commit.
# Create a new directory so a failed run cannot overwrite a live site.
set -euo pipefail
target=${1:?Bitte einen neuen Zielordner angeben}
mkdir -- "$target"
git archive HEAD:site | tar -xf - -C "$target"

# Relative links in the two guides refer to files in the repository.
repo=https://github.com/FrankMudhenn/postfuchs/blob/main
files=$(git ls-tree -r --name-only HEAD)
guide() {
  git show "HEAD:$1" | sed -E "s#\]\((docs/[^)]+|\.env\.example)\)#]($repo/\1)#g" >"$2/llms.txt"
  grep -Fq "]($repo/docs/betrieb.md)" "$2/llms.txt"
  while read -r link; do
    case "$link" in
      "$repo/"*) path=${link#"$repo/"} ;;
      https://*) continue ;;
      *) echo "Ungültiger Verweis in $1: $link" >&2; exit 1 ;;
    esac
    if ! grep -Fxq -- "${path%%#*}" <<<"$files"; then
      echo "Ziel in $1 fehlt: $path" >&2
      exit 1
    fi
  done < <(grep -oE '\]\([^)]+\)' "$2/llms.txt" | cut -c3- | tr -d ')')

  # Check the literal paths of this static site in the packaged directory.
  # The DOM tests also check URLs in CSS, fragments and the language switch.
  test -s "$2/index.html"
  while read -r link; do
    case "$link" in
      https://*|mailto:*|\#*) continue ;;
      */) link+=index.html ;;
    esac
    if ! test -s "$2/${link%%#*}"; then
      echo "Datei in $2 fehlt: $link" >&2
      exit 1
    fi
  done < <(grep -oE '(src|href)="[^"]+"' "$2/index.html" | cut -d '"' -f2)
}
test -s "$target/style.css"
guide llms.txt "$target"
guide llms.en.txt "$target/en"
