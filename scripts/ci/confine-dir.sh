# Sourced by gateway-up.sh and confine-check.sh: the folder of the confinement check
# (docs/development.md#confinement-check), with the downloaded lgw, the secrets and
# confine.env. $CONFINE_DIR, else $RUNNER_TEMP/aether-confine in CI, else
# ~/.cache/aether-confine. It must be the user's own, and nobody else may write in it:
# a folder another user prepared could hand over a different lgw or confine.env.

CONFINE_DIR=${CONFINE_DIR:-${RUNNER_TEMP:-${XDG_CACHE_HOME:-$HOME/.cache}}/aether-confine}

confine_dir_check() {
  if [ -L "$CONFINE_DIR" ] || [ ! -d "$CONFINE_DIR" ] \
    || [ "$(stat -c %u "$CONFINE_DIR")" != "$(id -u)" ] \
    || [ $(( 0$(stat -c %a "$CONFINE_DIR") & 022 )) -ne 0 ]; then
    echo "$CONFINE_DIR must be a folder of yours that nobody else can write in" >&2
    exit 1
  fi
}

confine_dir_create() {
  if [ ! -e "$CONFINE_DIR" ] && [ ! -L "$CONFINE_DIR" ]; then
    mkdir -p "$(dirname "$CONFINE_DIR")"
    install -d -m 700 "$CONFINE_DIR"
  fi
  confine_dir_check
}
