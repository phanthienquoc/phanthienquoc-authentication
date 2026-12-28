#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
cat > "$tmp/docker" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
case "${MOCK_DOCKER_MODE:-missing}" in
  missing)
    echo "ERROR: ${@: -1}: not found" >&2
    exit 1
    ;;
  existing)
    echo "Name: ${@: -1}"
    echo "Digest: sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    exit 0
    ;;
  unauthorized)
    echo "ERROR: unauthorized: authentication required" >&2
    exit 1
    ;;
  ambiguous)
    echo "ERROR: unexpected registry response" >&2
    exit 1
    ;;
  repository-missing)
    echo "ERROR: repository not found" >&2
    exit 1
    ;;
  *)
    echo "unknown mock mode" >&2
    exit 99
    ;;
esac
MOCK
chmod +x "$tmp/docker"

image="ghcr.io/phanthienquoc/auth-service/auth"
sha="610fce80afbd62dd33b39ffe1637a1c4a1fd7acd"
release="prod-v1.0.0-$sha"
guard="$root/scripts/verify-ghcr-tags-absent.sh"

expect_success() {
  local mode="$1"
  if ! PATH="$tmp:$PATH" MOCK_DOCKER_MODE="$mode" bash "$guard" "$image" "$sha" "$release"; then
    echo "Expected success for mode=$mode" >&2
    exit 1
  fi
}
expect_failure() {
  local mode="$1"
  if PATH="$tmp:$PATH" MOCK_DOCKER_MODE="$mode" bash "$guard" "$image" "$sha" "$release" >/dev/null 2>&1; then
    echo "Expected fail-closed behavior for mode=$mode" >&2
    exit 1
  fi
}

expect_success missing
expect_failure existing
expect_failure unauthorized
expect_failure ambiguous
expect_failure repository-missing

echo "PASS: missing tags are allowed; existing, unauthorized, ambiguous, and missing-repository responses fail closed."
