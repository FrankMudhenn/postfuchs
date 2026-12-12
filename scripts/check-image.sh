#!/usr/bin/env bash
# Run only in the Docker job. No registry push, exposed port or external service.
set -euo pipefail

image=${IMAGE:?}
version=$(node scripts/version.mjs)
source_url="https://github.com/FrankMudhenn/postfuchs/tree/${GITHUB_SHA:?}"
probe_image="$image-probe"
work=$(mktemp -d "${RUNNER_TEMP:?}/postfuchs.XXXXXXXX")
manifest="$RUNNER_TEMP/image-report"
mkdir "$manifest"
export POSTFUCHS_IMAGE="$image"
export PF_TEST_ID
PF_TEST_ID=$(node -p "require('node:crypto').randomBytes(16).toString('hex')")

# Use fresh bind mounts and the installation's Compose files. Empty out the
# list of additional environment files. No data or ports from an installation.
cp docker-compose.yml compose.image.yml "$work/"
empty_data_dirs() {
  sudo install -d -o 1000 -g 1000 -m 700 "$work/postfuchs-daten/"{scan,scan-privat,archiv,db}
}
empty_data_dirs
cat >"$work/probe.yml" <<'YAML'
services:
  postfuchs:
    ports: !reset []
    env_file: !reset []
    network_mode: none
    restart: 'no'
    environment:
      POSTFUCHS_SETUP_CODE: ${PF_TEST_ID:?}
YAML
compose() {
  docker compose --project-name "probe-${GITHUB_RUN_ID:?}-${GITHUB_RUN_ATTEMPT:?}" \
    --env-file /dev/null -f "$work/docker-compose.yml" -f "$work/compose.image.yml" \
    -f "$work/probe.yml" "$@"
}
clean_up() {
  compose down --timeout 15 || true
  docker image rm "$probe_image" >/dev/null 2>&1 || true
}
trap clean_up EXIT
smoke() {
  compose exec -T -e PF_TEST_ID="$PF_TEST_ID" postfuchs node --input-type=module - "$1" "$2" "$source_url" <scripts/image-smoke.mjs
  echo "PostFuchs $2 / $1 OK"
}

test "$(compose config --images)" = "$image"
compose config --format json | node --input-type=module -e '
  import assert from "node:assert/strict"
  import {readFileSync} from "node:fs"
  const service = JSON.parse(readFileSync(0)).services.postfuchs
  assert(!service.build && !service.ports?.length && service.network_mode === "none")
'
# Change only the local manifests in a separate build context. Neither
# an actual release nor a published tag is created by this check.
release=${version%-dev.*}
if [[ "$version" = "$release" ]]; then
  probe_version="$release-dev.0"
  first="$probe_image"
  second="$image"
  development="$probe_version"
else
  probe_version="$release"
  first="$image"
  second="$probe_image"
  development="$version"
fi
mkdir "$work/build"
git archive HEAD -- Dockerfile .dockerignore LICENSE CHANGELOG.md package.json package-lock.json \
  tsconfig.base.json apps packages ':(exclude,glob)**/.env*' | tar -x -C "$work/build"
(
  cd "$work/build"
  node "$GITHUB_WORKSPACE/scripts/version.mjs" "$probe_version"
  docker build --build-arg "POSTFUCHS_SOURCE_URL=$source_url" --tag "$probe_image" .
)

export POSTFUCHS_IMAGE="$first"
compose up -d --no-build --pull never
smoke setup "$development"
compose restart postfuchs
smoke verify "$development"
export POSTFUCHS_IMAGE="$second"
compose up -d --no-build --pull never
smoke verify "$release"

# Also exercise first-time setup on the release itself, with empty mounts.
compose down --timeout 15
mv "$work/postfuchs-daten" "$work/upgraded-data"
empty_data_dirs
compose up -d --no-build --pull never
smoke setup "$release"
compose restart postfuchs
smoke verify "$release"

# Collect only package data and public source identifiers, never environment
# variables or the data directory. This is the original, unmodified build.
test "$(docker image inspect --format '{{ index .Config.Labels "org.opencontainers.image.version" }}' "$image")" = "$version"
test "$(docker image inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "$image")" = "$GITHUB_SHA"
printf '%s\n' "$version" "$source_url" >"$manifest/source.txt"
docker image inspect --format '{{ .Id }} {{ .Os }}/{{ .Architecture }}' "$image" >>"$manifest/source.txt"
docker run --network none --rm "$image" node --version >>"$manifest/source.txt"
docker run --network none --rm "$image" cat /app/LICENSE | cmp LICENSE -
docker run --network none --rm "$image" cat /app/CHANGELOG.md | cmp CHANGELOG.md -
docker run --network none --rm "$image" dpkg-query -W -f='${binary:Package}\t${Version}\t${source:Package}\t${source:Version}\n' >"$manifest/debian.tsv"
docker run --network none --rm "$image" sh -ec '
  for file in /usr/share/doc/*/copyright; do
    test -s "$file" && printf "%s\n" "$file"
  done
' >"$manifest/copyright-files.txt"
test -s "$manifest/copyright-files.txt"
node scripts/check-licenses.mjs --markdown >"$manifest/npm.md"
node --input-type=module -e '
  import lock from "./package-lock.json" with { type: "json" }
  for (const [path, pkg] of Object.entries(lock.packages))
    if (path.includes("node_modules/") && !pkg.link)
      console.log([path, pkg.version, pkg.license, pkg.dev ? "dev" : ""].join("\t"))
' >"$manifest/npm.tsv"
