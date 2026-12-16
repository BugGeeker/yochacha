#!/usr/bin/env bash
# Run an actual FPK offline with a disposable fnOS grant and package user.
set -euo pipefail
cd "$(dirname "$0")/../.."
arch=${1:?amd64 or arm64}
case "$arch" in amd64|arm64) ;; *) exit 2 ;; esac
version=$(awk -F'"' '/^version = /{print $2;exit}' Cargo.toml)
out=$(cd "${FPK_DIST:-dist}" && pwd)
image=${YO_FPK_TEST_IMAGE:-}
if [[ -z "$image" ]]; then
  image=$(docker build --quiet --load --platform "linux/$arch" - <<'DOCKER'
FROM node:22.22.3-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends curl util-linux
DOCKER
  )
fi
docker run --rm --network none --platform "linux/$arch" \
  --mount "type=bind,src=$out/yochacha-$version-fnos-$arch.fpk,dst=/input.fpk,readonly" \
  -v "$PWD/tests/e2e:/tests/e2e:ro" "$image" bash -ec '
  for tool in pdfinfo pdftoppm; do
    if command -v "$tool"; then echo "Test image already has $tool" >&2; exit 1; fi
  done
  useradd -mr yochacha
  mkdir -p /pkg/app /library /pkgvar
  chown yochacha /pkgvar
  cd /pkg
  tar -xzf /input.fpk
  tar -xzf app.tgz -C app
  node /tests/e2e/packaging/pdf-tools.mjs /pkg/app
  export TRIM_PKGVAR=/pkgvar TRIM_APPDEST=/pkg/app TRIM_SERVICE_PORT=4380 TRIM_API_TOKEN=test-token
  if ! node /tests/e2e/packaging/fpk-pdf.mjs; then
    if test -f /pkgvar/service.log; then cat /pkgvar/service.log; fi
    exit 1
  fi
'
