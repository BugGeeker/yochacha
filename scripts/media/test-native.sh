#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
platform=${1:?target platform}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
tar -xzf dist/yochacha-*-"$platform".tar.gz -C "$tmp"
root=$(echo "$tmp"/yochacha-*)
for tool in ffmpeg ffprobe; do
  case "$platform" in
    macos-*) codesign --verify "$root/bin/$tool"
      if otool -L "$root/bin/$tool" | grep -E '^[[:space:]]' | grep -vE '[[:space:]]/(usr/lib|System/Library)/'; then exit 1; fi ;;
    linux-*) if ldd "$root/bin/$tool" | grep -E 'not found|lib(avcodec|avformat|x264|SvtAv1Enc|dav1d)'; then exit 1; fi ;;
  esac
done
# System ffmpeg creates the input and checks the outputs only. Poison the
# inherited search path of the gallery to catch a broken bundled tool path.
mkdir "$tmp/trap"
for tool in ffmpeg ffprobe; do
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
TEST_BIN="$tmp/trap" TEST_ROOT="$root" YO_TEST_START="$tmp/server" node tests/e2e/integration/transcode.mjs
