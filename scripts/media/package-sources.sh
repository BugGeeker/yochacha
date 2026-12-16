#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
version=$(awk -F'"' '/^version = /{print $2;exit}' Cargo.toml)
name=yochacha-$version-media-sources
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
scripts/media/build.sh sources "$tmp/$name"
out=${NATIVE_DIST:-dist}
mkdir -p "$out"
COPYFILE_DISABLE=1 tar --no-xattrs -C "$tmp" -czf "$out/$name.tar.gz" "$name"
