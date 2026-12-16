#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
out=previews/login
mkdir -p "$out" .tools/login
SIZE=1080 node login-demo/render.mjs all
ffmpeg -hide_banner -loglevel error -y -framerate 24 -i .tools/login/f%03d.png -frames:v 144 -vf "scale=960:960:out_color_matrix=bt709:flags=lanczos,format=yuv420p" -c:v libx264 -preset slow -crf 21 -g 144 -colorspace bt709 -color_primaries bt709 -color_trc bt709 -movflags +faststart -an "$out/album.mp4"
node login-demo/cover.mjs
ffmpeg -loglevel error -y -i "$out/album.mp4" -vf "select='not(mod(n,12))',scale=282:282,tile=4x3" -frames:v 1 .tools/login/sequence.jpg
