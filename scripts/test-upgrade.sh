#!/usr/bin/env bash
# Usage: scripts/test-upgrade.sh CANDIDATE_IMAGE   (or --baseline-only)
# Set PILOTDECK_STORE_LPK to an existing copy of the pinned store package.
set -euo pipefail
umask 077
candidate=${1:?supply a locally built candidate image or --baseline-only}
repo=$(cd "$(dirname "$0")/.." && pwd)
fixtures="$repo/tests/upgrade"
scratch=$(mktemp -d)
prefix="pilotdeck-upgrade-$(openssl rand -hex 6)"
network="$prefix-net"
app="$prefix-app"
provider="$prefix-idp"
data="$prefix-data"
evidence="$prefix-evidence"
fresh="$prefix-fresh"
app_data="$data"
cleanup() {
  docker rm -fv "$app" "$provider" "$prefix-probe" >/dev/null 2>&1 || true
  docker volume rm "$data" "$evidence" "$fresh" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
  rm -rf "$scratch"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
lpk=${PILOTDECK_STORE_LPK:-"$scratch/store.lpk"}
if [[ -z ${PILOTDECK_STORE_LPK:-} ]]; then
  curl --proto '=https' --proto-redir '=https' -fsSL --retry 3 -o "$lpk" \
    https://dl.lazycatmicroserver.com/appstore/lpks/pkgs/cloud.lazycat.app.pilotdeck/cloud.lazycat.app.pilotdeck-v0.1.0.lpk
fi
sha=0069936a8aeeb31b10974dd82db3aee720dfe2235776d990be9b706d24f82e96
printf '%s  %s\n' "$sha" "$lpk" | sha256sum --check --status
tar -xOf "$lpk" manifest.yml > "$scratch/baseline.yml"
old_image=$(sed -n 's/^    image: //p' "$scratch/baseline.yml")
old_digest=sha256:debb982dfd233562d2ba32c80d6ef624bc0a19286dae6252c86392e1af445f65
old_ref="${old_image%:*}@$old_digest"
if ! docker image inspect "$old_ref" >/dev/null 2>&1; then
  docker pull "$old_ref"
fi
printf 'store.lpk sha256=%s image=%s\n' "$sha" "$old_ref"
if [[ "$candidate" != --baseline-only ]]; then
  candidate=$(docker image inspect "$candidate" --format '{{.Id}}')
  printf 'candidate image=%s\n' "$candidate"
fi
mkdir "$scratch/ssl"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=upgrade-fixture \
  -addext 'subjectAltName=DNS:idp.test,DNS:pilotdeck.test' \
  -keyout "$scratch/ssl/key.pem" -out "$scratch/ssl/cert.pem" >/dev/null 2>&1
export IDP_SECRET NATIVE_PASSWORD ENROLLED_PASSWORD JWT_SECRET
IDP_SECRET=$(openssl rand -hex 24)
NATIVE_PASSWORD=$(openssl rand -hex 24)
ENROLLED_PASSWORD=$(openssl rand -hex 24)
JWT_SECRET=$(openssl rand -hex 32)
docker network create --internal "$network" >/dev/null
docker volume create "$data" >/dev/null
docker volume create "$evidence" >/dev/null
docker run --pull=never -d --name "$provider" --network "$network" \
  --network-alias idp.test --network-alias pilotdeck.test \
  -v "$fixtures:/fixture:ro" -v "$scratch/ssl:/ssl:ro" \
  -e IDP_SECRET --entrypoint node "$old_ref" /fixture/provider.mjs >/dev/null
pilot_home=/lzcapp/var/PilotDeck
render_env() {
  docker run --pull=never --rm --network none --entrypoint node \
    -v "$fixtures:/fixture:ro" -v "$1:/manifest.yml:ro" \
    -e JWT_SECRET -e IDP_SECRET -e NATIVE_PASSWORD "$old_ref" \
    /fixture/manifest.mjs "$2" > "$scratch/$2.env"
}
start_app() {
  docker run --pull=never -d --name "$app" --network "$network" --network-alias app \
    -v "$app_data:$pilot_home" -v "$scratch/ssl/cert.pem:/fixture-ca.pem:ro" \
    -e NODE_EXTRA_CA_CERTS=/fixture-ca.pem --env-file "$scratch/$2.env" "$1" >/dev/null
}
probe() {
  docker run --pull=never --rm --name "$prefix-probe" --network "$network" \
    -v "$fixtures:/fixture:ro" -v "$scratch/ssl/cert.pem:/fixture-ca.pem:ro" \
    -v "$app_data:$pilot_home:ro" -v "$evidence:/evidence" \
    -e NODE_EXTRA_CA_CERTS=/fixture-ca.pem -e NATIVE_PASSWORD -e ENROLLED_PASSWORD \
    --entrypoint node "$old_ref" --disable-warning=ExperimentalWarning /fixture/probe.mjs "$1"
}
render_env "$scratch/baseline.yml" baseline
start_app "$old_ref" baseline
probe baseline
if [[ "$candidate" != --baseline-only ]]; then
  docker stop --time 15 "$app" >/dev/null
  docker rm -v "$app" >/dev/null
  render_env "$repo/lzc-manifest.yml" candidate
  start_app "$candidate" candidate
  probe candidate
  docker restart --time 15 "$app" >/dev/null
  probe restart
  docker stop --time 15 "$app" >/dev/null
  docker rm -v "$app" >/dev/null
  docker volume create "$fresh" >/dev/null
  app_data="$fresh"
  start_app "$candidate" candidate
  probe fresh
fi
