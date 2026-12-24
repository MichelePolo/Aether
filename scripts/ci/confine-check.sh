#!/usr/bin/env bash
# The confinement check (see docs/development.md#confinement-check): Aether runs inside
# `lgw confine`, in a container on a network with no way out except the gateway that
# scripts/ci/gateway-up.sh started.
#
# 1. Through the gateway, with --require-local: the check passes only if Aether gets its
#    answer, tries nothing else, and the gateway's ledger has receipts for the key, all
#    served by a local model.
# 2. A control: Aether reaches a provider directly. The check must fail (exit 7) and
#    name the host and the port; a check that cannot fail proves nothing.
#
# It needs a built bundle (`npm run build`), Docker and jq, and runs from the checkout.
set -euo pipefail

# shellcheck source=scripts/ci/confine-dir.sh
. scripts/ci/confine-dir.sh
confine_dir_check
# shellcheck source=/dev/null
. "$CONFINE_DIR/confine.env"
image=docker.io/library/node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e

# AETHER_ANTHROPIC_OAUTH=0: the Claude login probe sends a request to Anthropic on boot
# (docs/reference/configuration.md), and a gateway-only Aether must not make it.
confine() {
  "$CONFINE_LGW" --json confine --image "$image" --key-file "$CONFINE_KEY_FILE" \
    --url "$CONFINE_URL" --env 'LGW_BASE_URL={gateway}/v1' --env 'LGW_API_KEY={key}' \
    --env "CONFINE_MODEL=$CONFINE_MODEL" --env AETHER_ANTHROPIC_OAUTH=0 "$@"
}

fail() {
  echo "FAIL: $1" >&2
  echo "report: $2" >&2
  exit 1
}

echo "== 1. through the gateway, --require-local"
code=0
report=$(confine --token-file "$CONFINE_TOKEN_FILE" --key-id "$CONFINE_KEY_ID" --require-local \
  -- node scripts/ci/confine-app.mjs) || code=$?
[ "$code" = 0 ] || fail "the check did not pass (exit $code)" "$report"
jq -e '.ok == true and .result.command.exit_code == 0 and .result.blocked == []
  and .result.receipts.requests >= 1 and .result.receipts.not_local == 0' <<< "$report" > /dev/null \
  || fail "unexpected report" "$report"
jq -r '"ok: \(.result.receipts.requests) request(s) in the ledger, all local; names seen: \(.result.names | join(", "))"' <<< "$report"

echo "== 2. control: a provider reached directly (Aether's errors below are expected)"
code=0
report=$(confine -- node scripts/ci/confine-app.mjs --direct) || code=$?
[ "$code" = 7 ] || fail "the check should fail with 7 (exit $code)" "$report"
jq -e '.ok == false and .error.code == "confine.escaped"
  and any(.result.blocked[]; .name == "api.provider.example" and .port == 443)' <<< "$report" > /dev/null \
  || fail "the report does not name api.provider.example:443" "$report"
jq -r '"ok: blocked \(.result.blocked | map("\(.name):\(.port)") | join(", "))"' <<< "$report"
