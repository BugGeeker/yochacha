#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
target=${1:?linux-amd64, linux-arm64, macos-amd64 or macos-arm64}
case "$target" in linux-amd64|linux-arm64|macos-amd64|macos-arm64) ;; *) exit 2 ;; esac
version=$(awk -F'"' '/^version = /{print $2;exit}' Cargo.toml)
name="yochacha-$version-$target"
mkdir -p dist
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
root="$temp/$name"
mkdir -p "$root/licenses"
bin=${2:-target/release}
cp "$bin/yochacha" "$bin/yo-origin" "$root/"
cp LICENSE README.md compose.release.yaml "$root/"
mkdir -p "$root/deploy/cdn"
cp deploy/*.md "$root/deploy/"
cp deploy/cdn/README.md "$root/deploy/cdn/"
cp packages/ui/src/shadcn-vue/LICENSE "$root/licenses/shadcn-vue.txt"
cp -R apps/web/dist "$root/web"
test -f "$root/web/index.html"
cat > "$root/start.sh" <<'START'
#!/bin/sh
set -eu
base=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
export YOCHACHA_WEB="$base/web"
export YOCHACHA_DATA="${YOCHACHA_DATA:-$HOME/.yochacha}"
umask 077
exec "$base/yochacha"
START
chmod 755 "$root/start.sh"
COPYFILE_DISABLE=1 tar -C "$temp" -czf "dist/$name.tar.gz" "$name"
