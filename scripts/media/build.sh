#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
platform=${1:?target platform}
cache=${YO_MEDIA_SOURCES:-"$here/../../target/media-sources"}
out=${2:-"$here/../../target/media/$platform"}
mkdir -p "$cache" "$out"
cache=$(cd "$cache" && pwd)
out=$(cd "$out" && pwd)
YO_MEDIA_SOURCES="$cache" bash "$here/pdf.sh" "$platform" "$out"
jobs=${JOBS:-4}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
prefix="$PWD/prefix"
export PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig"
unset PKG_CONFIG_PATH
verify() {
  if command -v sha256sum >/dev/null; then sha256sum -c -; else shasum -a 256 -c -; fi
}
while read -r sha url; do
  file="$cache/${url##*/}"
  if [[ ! -f "$file" ]]; then
    curl --connect-timeout 20 --max-time 180 -fLsS --proto '=https' --proto-redir '=https' --retry 3 "$url" -o "$work/download"
    echo "$sha  $work/download" | verify
    mv "$work/download" "$file"
  fi
  echo "$sha  $file" | verify
  if [[ "$platform" == sources ]]; then
    cp "$file" "$out/"
    continue
  fi
  dir=${url##*/}
  dir=${dir%%_*}
  dir=${dir%-[0-9]*.*.*.tar.xz}
  mkdir "$dir"
  tar -xf "$file" -C "$dir" --strip-components=1
done <"$here/sources.lock"
if [[ "$platform" == sources ]]; then
  cp "$here"/{build.sh,sources.lock,Dockerfile} "$out/"
  exit 0
fi
xopts=()
fopts=()
mopts=()
copts=()
case "$(uname -s)/$platform" in
 Darwin/macos-*)
  case "$platform" in
   macos-arm64) arch=arm64; cpu=aarch64 ;;
   macos-amd64) arch=x86_64; cpu=x86_64 ;;
   *) exit 2 ;;
  esac
  export MACOSX_DEPLOYMENT_TARGET=11.0
  xopts=(--host="$cpu-apple-darwin" --extra-cflags="-arch $arch" --extra-ldflags="-arch $arch")
  copts=(-DCMAKE_OSX_ARCHITECTURES="$arch")
  cat > darwin.ini <<CROSS
[binaries]
c = ['clang', '-arch', '$arch']
ar = 'ar'
strip = 'strip'
[host_machine]
system = 'darwin'
cpu_family = '$cpu'
cpu = '$cpu'
endian = 'little'
CROSS
  mopts=(--cross-file darwin.ini)
  fopts=(--arch="$cpu" --enable-cross-compile --target-os=darwin --cc=clang --extra-cflags="-arch $arch" --extra-ldflags="-arch $arch -Wl,-dead_strip")
  ;;
 Linux/linux-*)
  case "$(uname -m)/$platform" in aarch64/linux-arm64|x86_64/linux-amd64) ;; *) exit 2 ;; esac
  fopts=(--extra-ldflags=-Wl,--gc-sections)
  ;;
 *) exit 2 ;;
esac
cmake -S svt-av1 -B svt -G Ninja -DCMAKE_INSTALL_PREFIX="$prefix" -DCMAKE_INSTALL_LIBDIR=lib \
  -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DBUILD_APPS=OFF -DBUILD_TESTING=OFF "${copts[@]}"
cmake --build svt -j "$jobs"
cmake --install svt
meson setup dav-build dav1d --prefix="$prefix" --libdir=lib --default-library=static \
  --buildtype=release -Denable_tools=false -Denable_tests=false "${mopts[@]}"
ninja -C dav-build -j "$jobs" install
(cd x264 && ./configure --prefix="$prefix" --enable-static --disable-cli --disable-opencl \
  --bit-depth=8 --chroma-format=420 --enable-pic "${xopts[@]}" && make -j "$jobs" && make install)
(cd ffmpeg && ./configure --prefix="$prefix" --disable-autodetect --disable-everything \
  --disable-doc --disable-debug --disable-ffplay --disable-avdevice --disable-shared --enable-static \
  --enable-gpl --enable-libsvtav1 --enable-libx264 --enable-libdav1d --enable-zlib \
  --pkg-config-flags=--static --enable-network --enable-protocol=file,pipe,http,tcp \
  --enable-demuxer=concat,mov,matroska,image2,image2pipe,gif,image_gif_pipe,image_jpeg_pipe,image_png_pipe,image_webp_pipe --enable-muxer=mp4,image2pipe,null \
  --enable-decoder=libdav1d,h264,hevc,vp8,vp9,mpeg4,mjpeg,prores,png,webp,aac,alac,ac3,eac3,mp3,opus,vorbis,flac,pcm_s16le,pcm_s24le,pcm_s16be,pcm_s24be,pcm_f32le \
  --enable-encoder=libsvtav1,libx264,aac,png,wrapped_avframe,pcm_s16le \
  --enable-parser=aac,ac3,av1,h264,hevc,vp8,vp9,mpeg4video,mpegaudio,opus,vorbis,flac,mjpeg,png,gif,webp \
  --enable-bsf=h264_mp4toannexb,hevc_mp4toannexb,aac_adtstoasc,av1_frame_merge,extract_extradata \
  --enable-filter=scale,setsar,pad,select,transpose,hflip,vflip,rotate,format,aformat,aresample,null,anull \
  "${fopts[@]}" || { tail -70 ffbuild/config.log; exit 1; }
  make -j "$jobs" ffmpeg ffprobe)
mkdir -p "$out/bin" "$out/licenses"
for tool in ffmpeg ffprobe; do
  cp "ffmpeg/$tool" "$out/bin/$tool"
  if [[ $platform == macos-* ]]; then codesign --force --sign - "$out/bin/$tool"; fi
done
cp ffmpeg/COPYING.GPLv2 "$out/licenses/ffmpeg-GPLv2.txt"
cp ffmpeg/LICENSE.md "$out/licenses/ffmpeg.md"
cp x264/COPYING "$out/licenses/x264.txt"
cp dav1d/COPYING "$out/licenses/dav1d.txt"
cp svt-av1/{LICENSE.md,LICENSE-BSD2.md,PATENTS.md} "$out/licenses/"
cp "$here"/{sources.lock,build.sh} "$out/licenses/"
