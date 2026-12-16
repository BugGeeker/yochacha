#!/usr/bin/env bash
# Build just the two offline PDF utilities. No system Poppler, fontconfig,
# Homebrew paths or network support in the resulting executables.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
platform=${1:?target platform}
cache=${YO_MEDIA_SOURCES:-"$here/../../target/media-sources"}
out=${2:-"$here/../../target/media/$platform"}
mkdir -p "$cache" "$out"
cache=$(cd "$cache" && pwd)
out=$(cd "$out" && pwd)
jobs=${JOBS:-4}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
verify() {
  if command -v sha256sum >/dev/null; then sha256sum -c -; else shasum -a 256 -c -; fi
}
while read -r sha dir url; do
  file="$cache/${url##*/}"
  if [[ ! -f "$file" ]]; then
    curl --connect-timeout 20 --max-time 180 -fLsS --proto '=https' --proto-redir '=https' --retry 3 "$url" -o download
    echo "$sha  download" | verify
    mv download "$file"
  fi
  echo "$sha  $file" | verify
  if [[ $platform == sources ]]; then
    cp "$file" "$out/"
  else
    mkdir "$dir"
    tar -xf "$file" -C "$dir" --strip-components=1
  fi
done <"$here/pdf.lock"
if [[ $platform == sources ]]; then
  cp "$here"/{pdf.sh,pdf.lock} "$out/"
  exit 0
fi

prefix="$PWD/prefix"
export PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig"
unset PKG_CONFIG_PATH
opts=(-G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_LIBDIR=lib
  -DCMAKE_INSTALL_PREFIX="$prefix" -DCMAKE_PREFIX_PATH="$prefix"
  -DBUILD_SHARED_LIBS=OFF -DBUILD_TESTING=OFF -DCMAKE_POLICY_VERSION_MINIMUM=3.5)
case "$(uname -s)/$platform" in
  Darwin/macos-arm64|Darwin/macos-amd64)
    arch=arm64
    if [[ $platform == macos-amd64 ]]; then arch=x86_64; fi
    opts+=(-DCMAKE_OSX_ARCHITECTURES="$arch" -DCMAKE_OSX_DEPLOYMENT_TARGET=11.0
      "-DCMAKE_IGNORE_PREFIX_PATH=/opt/homebrew;/usr/local;/opt/local")
    ;;
  Linux/linux-*)
    case "$(uname -m)/$platform" in aarch64/linux-arm64|x86_64/linux-amd64) ;; *) exit 2 ;; esac
    opts+=("-DCMAKE_EXE_LINKER_FLAGS=-static-libstdc++ -static-libgcc")
    ;;
  *) exit 2 ;;
esac
library() {
  local project=$1
  shift
  cmake -S "$project" -B "$project-build" "${opts[@]}" "$@"
  cmake --build "$project-build" -j "$jobs" --target install
}
library png -DPNG_SHARED=OFF -DPNG_STATIC=ON -DPNG_TESTS=OFF -DPNG_TOOLS=OFF
library jpeg -DENABLE_SHARED=OFF -DWITH_SIMD=OFF -DWITH_TURBOJPEG=OFF -DWITH_TOOLS=OFF
library openjpeg -DBUILD_CODEC=OFF -DBUILD_DOC=OFF
library freetype -DFT_DISABLE_HVF=ON -DFT_DISABLE_BZIP2=ON -DFT_DISABLE_BROTLI=ON -DFT_DISABLE_HARFBUZZ=ON -DFT_DISABLE_PNG=ON

# The generic backend normally hardcodes the build prefix. Read both resource
# directories from our launcher instead, including when installed under spaces.
sed -i.bak -e '1i\
#include <cstdlib>
' -e 's/#    define POPPLER_FONTSDIR nullptr/#    define POPPLER_FONTSDIR std::getenv("YOCHACHA_PDF_FONTS")/' \
  -e 's/std::string { POPPLER_DATADIR }/std::string { std::getenv("YOCHACHA_PDF_DATA") ? std::getenv("YOCHACHA_PDF_DATA") : POPPLER_DATADIR }/' poppler/poppler/GlobalParams.cc
grep -q YOCHACHA_PDF_FONTS poppler/poppler/GlobalParams.cc
grep -q YOCHACHA_PDF_DATA poppler/poppler/GlobalParams.cc
cmake -S poppler -B poppler-build "${opts[@]}" -DFONT_CONFIGURATION=generic \
  -DENABLE_GLIB=OFF -DENABLE_QT5=OFF -DENABLE_QT6=OFF -DENABLE_CPP=OFF \
  -DENABLE_LIBCURL=OFF -DENABLE_NSS3=OFF -DENABLE_GPGME=OFF -DENABLE_BOOST=OFF \
  -DENABLE_BROTLI=OFF -DENABLE_LCMS=OFF -DENABLE_LIBTIFF=OFF -DENABLE_HARFBUZZ=OFF \
  -DCMAKE_DISABLE_FIND_PACKAGE_Cairo=ON -DBUILD_MANUAL_TESTS=OFF \
  -DPNG_LIBRARY="$prefix/lib/libpng16.a" -DPNG_PNG_INCLUDE_DIR="$prefix/include" \
  -DJPEG_LIBRARY="$prefix/lib/libjpeg.a" -DJPEG_INCLUDE_DIR="$prefix/include"
cmake --build poppler-build -j "$jobs" --target pdfinfo pdftoppm

mkdir -p "$out/bin" "$out/licenses/pdf" "$out/share/poppler/fonts"
for tool in pdfinfo pdftoppm; do
  cp "poppler-build/utils/$tool" "$out/bin/$tool"
  if [[ $platform == macos-* ]]; then
    strip -x "$out/bin/$tool"
    codesign --force --sign - "$out/bin/$tool"
  else
    strip "$out/bin/$tool"
  fi
done
cp -R data/{cMap,cidToUnicode,nameToUnicode,unicodeMap} "$out/share/poppler/"
# Poppler's generic backend uses the historical URW filenames for Base 14.
while read -r from to; do
  cp "fonts/fonts/$from.t1" "$out/share/poppler/fonts/$to.pfb"
done <<'FONTS'
NimbusMonoPS-Regular n022003l
NimbusMonoPS-Bold n022004l
NimbusMonoPS-BoldItalic n022024l
NimbusMonoPS-Italic n022023l
NimbusSans-Regular n019003l
NimbusSans-Bold n019004l
NimbusSans-BoldItalic n019024l
NimbusSans-Italic n019023l
StandardSymbolsPS s050000l
NimbusRoman-Bold n021004l
NimbusRoman-BoldItalic n021024l
NimbusRoman-Italic n021023l
NimbusRoman-Regular n021003l
D050000L d050000l
FONTS
licenses="$out/licenses/pdf"
cp "$here"/{pdf.sh,pdf.lock} "$licenses/"
for file in poppler/{COPYING,COPYING3} freetype/LICENSE.TXT freetype/docs/{FTL.TXT,GPLv2.TXT} \
  png/LICENSE jpeg/{LICENSE.md,README.ijg} openjpeg/LICENSE data/COPYING* fonts/{LICENSE,COPYING}; do
  cp "$file" "$licenses/${file//\//-}"
done
