#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
version=${1:?provide a numeric version}
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || exit 2
out="$PWD/dist"
mkdir -p "$out"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
shift
case "$#" in
  0) ;;
  1) [[ "$1" == --nosign ]] || exit 2 ;;
  2) set -- --key "$1" --cert "$2" ;;
  *) exit 2 ;;
esac
for arch in amd64 arm64; do
  platform=x86
  if [[ "$arch" == arm64 ]]; then platform=arm; fi
  root="$tmp/$arch"
  cp -R deploy/fpk "$root"
  mkdir -p "$root/wizard"
  cp LICENSE "$root/app/"
  sed "s/VERSION/$version/g;s/PLATFORM/$platform/g" deploy/fpk/manifest > "$root/manifest"
  sed "s/VERSION/$version/g" deploy/fpk/app/docker/docker-compose.yaml > "$root/app/docker/docker-compose.yaml"
  (cd "$root" && fnpack build "$@")
  mv "$root/yochacha.fpk" "$out/yochacha-$version-fnos-$arch.fpk"
done
