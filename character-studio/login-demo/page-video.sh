#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
mkdir -p .tools/login
FULL=1 node login-demo/show.mjs
ffmpeg -hide_banner -loglevel error -y -framerate 24 -i .tools/login/web%03d.png -frames:v 144 -vf "scale=out_color_matrix=bt709:flags=lanczos,format=yuv420p" -c:v libx264 -preset fast -crf 17 -g 144 -colorspace bt709 -color_primaries bt709 -color_trc bt709 -movflags +faststart -an previews/login/page.mp4
