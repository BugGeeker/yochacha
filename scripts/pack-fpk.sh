#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
version=${1:?provide a numeric version}
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || exit 2
out="${FPK_DIST:-$PWD/dist}"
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
  mkdir -p "$root/wizard" "$root/app"
  mkdir -p "$root/app/ui/images"
  cp "$root/ICON.PNG" "$root/app/ui/images/icon_64.png"
  cp "$root/ICON_256.PNG" "$root/app/ui/images/icon_256.png"
  chmod 755 "$root/app" "$root/app/ui" "$root/app/ui/images"
  chmod 644 "$root/app/ui/config" "$root/app/ui/images/"*.png
  sed "s/VERSION/$version/g;s/PLATFORM/$platform/g" deploy/fpk/manifest > "$root/manifest"
  name="yochacha-$version-linux-$arch"
  tar -xzf "$out/$name.tar.gz" -C "$tmp"
  for item in yochacha yo-origin start.sh bin share web licenses LICENSE; do
    cp -R "$tmp/$name/$item" "$root/app/"
  done
  test -s "$root/app/web/index.html"
  test -s "$root/app/share/poppler/cMap/Adobe-GB1/UniGB-UTF16-H"
  test -s "$root/app/share/poppler/fonts/n019003l.pfb"
  test -s "$root/app/licenses/media/pdf/pdf.lock"
  for exe in yochacha yo-origin bin/ffmpeg bin/ffprobe bin/pdfinfo bin/pdftoppm; do
    file "$root/app/$exe" | grep -E 'ELF 64-bit' | grep -Eq "$(if [[ $arch == amd64 ]]; then echo 'x86[-_]64'; else echo 'aarch64|arm64'; fi)"
  done
  chmod 755 "$root/app/"{start.sh,yochacha,yo-origin,bin/ffmpeg,bin/ffprobe,bin/pdfinfo,bin/pdftoppm} "$root"/cmd/*
  # Release signing may run with umask 077. The package user must be able
  # to traverse the app directories and read the bundled resources.
  chmod -R a+rX "$root"
  # fnpack recreates directories under its own umask. Keep the caller's
  # restrictive umask for key material and relax it only for public payloads.
  (cd "$root" && umask 022 && COPYFILE_DISABLE=1 fnpack build "$@")
  mv "$root/yochacha.fpk" "$out/yochacha-$version-fnos-$arch.fpk"
done
