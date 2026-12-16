#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
platform=${1:?target platform}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
version=$(awk -F'"' '/^version = /{print $2;exit}' Cargo.toml)
name="yochacha-$version-$platform"
tar -xzf "${NATIVE_DIST:-dist}/$name.tar.gz" -C "$tmp"
root="$tmp/Private Library"
mv "$tmp/$name" "$root"
for tool in ffmpeg ffprobe pdfinfo pdftoppm; do
  case "$platform" in
    macos-*) codesign --verify "$root/bin/$tool"
      if otool -L "$root/bin/$tool" | grep -E '^[[:space:]]' | grep -vE '[[:space:]]/(usr/lib|System/Library)/'; then exit 1; fi ;;
    linux-*) if ldd "$root/bin/$tool" | grep -E 'not found|lib(avcodec|avformat|x264|SvtAv1Enc|dav1d|poppler|png|jpeg|openjp2|freetype|fontconfig|stdc\+\+)'; then exit 1; fi ;;
  esac
done
node tests/e2e/packaging/pdf-tools.mjs "$root"
# System ffmpeg creates the input and checks the outputs only. Poison the
# inherited search path of the gallery to catch a broken bundled tool path.
mkdir "$tmp/trap"
for tool in ffmpeg ffprobe pdfinfo pdftoppm; do
  printf '#!/bin/sh\nexit 91\n' > "$tmp/trap/$tool"
  chmod +x "$tmp/trap/$tool"
done
cat > "$tmp/server" <<'START'
#!/bin/sh
export PATH="$TEST_BIN:$PATH"
exec "$TEST_ROOT/start.sh"
START
chmod +x "$tmp/server"
if [[ $platform == linux-* ]]; then
  node tests/e2e/performance/image-memory.mjs "$root/start.sh"
fi
export TEST_BIN="$tmp/trap" TEST_ROOT="$root" YO_TEST_START="$tmp/server"
node tests/e2e/integration/pdf.mjs
node tests/e2e/integration/transcode.mjs
