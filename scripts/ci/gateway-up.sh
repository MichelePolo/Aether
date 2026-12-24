#!/usr/bin/env bash
# Starts a throwaway LLM Enterprise Gateway for the confinement check (see
# docs/development.md#confinement-check), the way its installation guide does: the
# released `lgw`, checked against the SHA-256 pinned in the workflow, installs the
# gateway with the published images (lgw pins them by digest); the fake Ollama goes
# behind it as a provider with one model; then a key for Aether and an Admin API token
# that reads the key's receipts.
#
# Everything lives in $CONFINE_DIR (scripts/ci/confine-dir.sh), outside the checkout that
# `lgw confine` mounts in the container; in CI it goes away with the runner. The secrets
# (the key, the token, the installation's admin token) stay in files with mode 600 and
# are never printed.
#
#   LGW_VERSION  the gateway release (required)
#   LGW_SHA256   the SHA-256 of that release's lgw, its line in SHA256SUMS (required)
#   CONFINE_DIR  see scripts/ci/confine-dir.sh
#   LGW_PORT     the gateway's public port, default 18480
#   OLLAMA_PORT  the fake Ollama's port, default 11500
#
# It writes $CONFINE_DIR/confine.env for scripts/ci/confine-check.sh.
set -euo pipefail

: "${LGW_VERSION:?set LGW_VERSION to the gateway release, for example 0.7.0}"
: "${LGW_SHA256:?set LGW_SHA256 to the SHA-256 of lgw in that release}"
repo=$(pwd)
# shellcheck source=scripts/ci/confine-dir.sh
. "$repo/scripts/ci/confine-dir.sh"
confine_dir_create
dir=$CONFINE_DIR
port=${LGW_PORT:-18480}
ollama_port=${OLLAMA_PORT:-11500}
model=ci-model

mkdir -p "$dir/download"
install -d -m 700 "$dir/secrets"

echo "== lgw $LGW_VERSION"
(
  cd "$dir/download"
  base=https://github.com/MichelePolo/LLMEnterpriseGateway/releases/download/v$LGW_VERSION
  rm -f lgw
  curl -fsSL -o lgw "$base/lgw"
  echo "$LGW_SHA256  lgw" | sha256sum -c -
  chmod 755 lgw
)
# The folder name is the compose project's name: keep it specific.
lgw() { "$dir/download/lgw" --dir "$dir/aether-ci-gateway" "$@"; }

echo "== fake Ollama on 127.0.0.1:$ollama_port"
nohup node "$repo/scripts/ci/fake-ollama.mjs" "$ollama_port" > "$dir/fake-ollama.log" 2>&1 &
for _ in $(seq 30); do
  curl -fs -o /dev/null "http://127.0.0.1:$ollama_port/api/version" && break
  sleep 1
done

echo "== install"
lgw install --json --public-url "http://127.0.0.1:$port" --tls off \
  --admin-email ci@example.com > "$dir/install.json"
org=$(lgw api GET /organizations --field /body/data/0/id)
project=$(lgw api GET "/organizations/$org/projects" --field /body/data/0/id)

echo "== provider, deployment and model $model"
lgw api GET /installation/settings --field /body > "$dir/settings.json"
lgw api PUT /installation/settings --body-file "$dir/settings.json" \
  --set "/egress_allowlist/-={\"cidr_or_host\": \"127.0.0.1\", \"ports\": [$ollama_port], \"note\": \"fake Ollama\"}" \
  --if-match "$(lgw api GET /installation/settings --field /etag)" --field /status
provider=$(lgw api POST "/organizations/$org/providers" --set '/name="Ollama (CI)"' \
  --set '/family="ollama"' --set "/base_url=\"http://127.0.0.1:$ollama_port\"" --field /body/id)
lgw api POST "/organizations/$org/providers/$provider/test" --field /body > "$dir/provider-test.json"
capabilities=$(lgw field /catalog/0/capabilities < "$dir/provider-test.json")
deployment=$(lgw api POST "/organizations/$org/providers/$provider/deployments" \
  --set "/name=\"$model\"" --set "/upstream_model=\"$model\"" \
  --set "/capabilities=$capabilities" --field /body/id)
cat > "$dir/model.json" <<JSONEOF
{"name": "$model", "route": {"strategy": "priority",
 "targets": [{"deployment_id": "$deployment", "priority": 0}]}}
JSONEOF
lgw api POST "/organizations/$org/models" --body-file "$dir/model.json" --field /body/name

echo "== key and token"
key_id=$(lgw api POST "/organizations/$org/projects/$project/keys" --set '/name="aether-ci"' \
  --secret-out "/secret=$dir/secrets/key" --field /body/id)
lgw api POST /me/access-tokens --set '/name="aether-confine"' --set /expires_in_days=1 \
  --secret-out "/secret=$dir/secrets/token" --field /body/id > /dev/null

# A new key reaches the nodes with the next configuration snapshot. The header file
# keeps the key off curl's command line.
printf 'Authorization: Bearer %s\n' "$(cat "$dir/secrets/key")" > "$dir/secrets/header"
chmod 600 "$dir/secrets/header"
status=000
for _ in $(seq 60); do
  status=$(curl -s -o /dev/null -w '%{http_code}' -H "@$dir/secrets/header" \
    "http://127.0.0.1:$port/v1/models" || true)
  [ "$status" = 200 ] && break
  sleep 1
done
rm -f "$dir/secrets/header"
if [ "$status" != 200 ]; then
  echo "the gateway does not accept the new key yet (HTTP $status)" >&2
  exit 1
fi

cat > "$dir/confine.env" <<ENVEOF
CONFINE_LGW=$dir/download/lgw
CONFINE_URL=http://127.0.0.1:$port
CONFINE_KEY_FILE=$dir/secrets/key
CONFINE_TOKEN_FILE=$dir/secrets/token
CONFINE_KEY_ID=$key_id
CONFINE_MODEL=$model
ENVEOF
echo "== ready: key $key_id, model $model, gateway http://127.0.0.1:$port"
