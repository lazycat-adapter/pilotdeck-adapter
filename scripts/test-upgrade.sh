#!/usr/bin/env bash
# Usage: scripts/test-upgrade.sh IMAGE, --recorded IMAGE, --baseline-only,
# or --capture RECORDING.json (requires live access to the store image).
# Set PILOTDECK_STORE_LPK to an existing copy of the pinned store package.
set -euo pipefail
umask 077
mode=auto
capture_file=
case "${1:-}" in
  --recorded) mode=recorded; shift ;;
  --capture) mode=capture; capture_file=${2:?supply a destination JSON file}; shift 2 ;;
  --baseline-only) mode=baseline; shift ;;
esac
candidate=
if [[ "$mode" == auto || "$mode" == recorded ]]; then
  candidate=${1:?supply a locally built candidate image}
fi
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
placeholder="$prefix-placeholder"
app_data="$data"
cleanup() {
  docker rm -fv "$app" "$provider" "$prefix-probe" >/dev/null 2>&1 || true
  docker volume rm "$data" "$evidence" "$fresh" "$placeholder" >/dev/null 2>&1 || true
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
printf 'store.lpk sha256=%s image=%s\n' "$sha" "$old_ref"
if [[ -n "$candidate" ]]; then
  candidate=$(docker image inspect "$candidate" --format '{{.Id}}')
  printf 'candidate image=%s\n' "$candidate"
fi
if [[ "$mode" != recorded ]] && ! docker image inspect "$old_ref" >/dev/null 2>&1; then
  if ! LC_ALL=C docker pull "$old_ref" > "$scratch/pull.log" 2>&1; then
    cat "$scratch/pull.log" >&2
    if [[ "$mode" == auto ]] && grep -Eiq 'unauthorized|authentication required|no basic auth credentials|(^|[^0-9])(401 Unauthorized|403 Forbidden)([^0-9]|$)|denied: requested access to the resource is denied' "$scratch/pull.log"; then
      echo 'Registry denied access to the pinned store image. Using its recorded synthetic state.'
      mode=recorded
    else
      exit 1
    fi
  fi
fi
helper=$old_ref
if [[ "$mode" == recorded ]]; then
  helper=$candidate
  (cd "$fixtures" && sha256sum --check recorded-store.sha256)
  echo 'Upgrade baseline: recorded store state. Passwords and test session signatures are generated for this run.'
else
  echo 'Upgrade baseline: live pinned store image, real OIDC and native sessions.'
fi
mkdir "$scratch/ssl"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=upgrade-fixture \
  -addext 'subjectAltName=DNS:idp.test,DNS:pilotdeck.test' \
  -keyout "$scratch/ssl/key.pem" -out "$scratch/ssl/cert.pem" >/dev/null 2>&1
export IDP_SECRET MODEL_KEY NATIVE_PASSWORD ENROLLED_PASSWORD JWT_SECRET
IDP_SECRET=$(openssl rand -hex 24)
MODEL_KEY=$(openssl rand -hex 24)
NATIVE_PASSWORD=$(openssl rand -hex 24)
ENROLLED_PASSWORD=$(openssl rand -hex 24)
JWT_SECRET=$(openssl rand -hex 32)
docker network create --internal "$network" >/dev/null
docker volume create "$data" >/dev/null
docker volume create "$evidence" >/dev/null
docker run --pull=never -d --name "$provider" --network "$network" \
  --network-alias idp.test --network-alias pilotdeck.test \
  -v "$fixtures:/fixture:ro" -v "$scratch/ssl:/ssl:ro" \
  -e IDP_SECRET -e MODEL_KEY --entrypoint node "$helper" /fixture/provider.mjs >/dev/null
pilot_home=/lzcapp/var/PilotDeck
render_env() {
  docker run --pull=never --rm --network none --entrypoint node \
    -v "$fixtures:/fixture:ro" -v "$1:/manifest.yml:ro" \
    -e JWT_SECRET -e IDP_SECRET -e NATIVE_PASSWORD "$helper" \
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
    -e NODE_EXTRA_CA_CERTS=/fixture-ca.pem -e NATIVE_PASSWORD -e ENROLLED_PASSWORD -e MODEL_KEY \
    --entrypoint node "$helper" --disable-warning=ExperimentalWarning /fixture/probe.mjs "$1"
}
recording() {
  docker run --pull=never --rm --network none --entrypoint node \
    -v "$fixtures:/fixture:ro" -v "$data:$pilot_home" -v "$evidence:/evidence" \
    -e STORE_IMAGE="$old_ref" -e STORE_LPK_SHA="$sha" -e JWT_SECRET -e NATIVE_PASSWORD -e MODEL_KEY \
    "$helper" --disable-warning=ExperimentalWarning /fixture/recording.mjs "$1"
}
render_env "$scratch/baseline.yml" baseline
if [[ "$mode" == recorded ]]; then
  recording replay
else
  start_app "$old_ref" baseline
  docker exec -i "$app" node --input-type=module < "$fixtures/seed-general.mjs"
  probe baseline
  docker stop --time 15 "$app" >/dev/null
  docker rm -v "$app" >/dev/null
  if [[ "$mode" == capture ]]; then
    recording capture > "$scratch/recording.json"
    install -m 0644 "$scratch/recording.json" "$capture_file"
    echo "Captured sanitized store data in $capture_file"
  fi
fi
if [[ -n "$candidate" ]]; then
  docker volume create "$placeholder" >/dev/null
  # Copy the stopped store volume so this upgrade also starts with old-layout
  # users and transcripts. Restore the exact original startup configuration.
  docker run --pull=never --rm --network none --entrypoint node \
    -v "$data:/source:ro" -v "$placeholder:/destination" -v "$evidence:/evidence:ro" \
    "$helper" --input-type=module -e '
      import { cpSync, copyFileSync } from "node:fs";
      cpSync("/source", "/destination", { recursive: true });
      copyFileSync("/evidence/untouched-store.yaml", "/destination/pilotdeck.yaml");
    '
  render_env "$repo/lzc-manifest.yml" candidate
  start_app "$candidate" candidate
  probe candidate
  docker restart --time 15 "$app" >/dev/null
  probe restart
  docker stop --time 15 "$app" >/dev/null
  docker rm -v "$app" >/dev/null
  app_data="$placeholder"
  start_app "$candidate" candidate
  probe placeholder
  docker stop --time 15 "$app" >/dev/null
  docker rm -v "$app" >/dev/null
  docker volume create "$fresh" >/dev/null
  app_data="$fresh"
  start_app "$candidate" candidate
  probe fresh
fi
