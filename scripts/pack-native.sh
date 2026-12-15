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
media="target/media/$target"
mkdir -p "$root/bin"
for tool in ffmpeg ffprobe; do
  test -x "$media/bin/$tool" || { echo "Missing $media/bin/$tool (see deploy/release.md)" >&2; exit 1; }
  cp "$media/bin/$tool" "$root/bin/"
done
cmp scripts/media/sources.lock "$media/licenses/sources.lock"
cp -R "$media/licenses" "$root/licenses/media"
cp LICENSE README.md compose.release.yaml "$root/"
mkdir -p "$root/deploy/cdn"
cp deploy/*.md "$root/deploy/"
cp -R deploy/images "$root/deploy/"
cp deploy/cdn/README.md "$root/deploy/cdn/"
cp packages/ui/src/shadcn-vue/LICENSE "$root/licenses/shadcn-vue.txt"
cp -R apps/web/dist "$root/web"
test -f "$root/web/index.html"
cat > "$root/start.sh" <<'START'
#!/bin/sh
set -eu
base=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
for tool in ffmpeg ffprobe; do
  test -x "$base/bin/$tool" || { echo "Missing $base/bin/$tool" >&2; exit 1; }
done
export PATH="$base/bin:$PATH"
export YOCHACHA_WEB="$base/web"
export YOCHACHA_DATA="${YOCHACHA_DATA:-$HOME/.yochacha}"
umask 077
exec "$base/yochacha"
START
chmod 755 "$root/start.sh"
COPYFILE_DISABLE=1 tar -C "$temp" -czf "dist/$name.tar.gz" "$name"
