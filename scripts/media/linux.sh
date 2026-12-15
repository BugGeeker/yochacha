#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
arch=${1:?amd64 or arm64}
case "$arch" in amd64|arm64) ;; *) exit 2 ;; esac
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
scripts/media/build.sh sources "$tmp"
docker buildx build --platform "linux/$arch" --build-context "archives=$tmp" \
  --output "type=local,dest=target/media/linux-$arch" scripts/media
