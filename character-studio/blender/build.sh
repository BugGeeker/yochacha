#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
app=Blender.app/Contents/MacOS/Blender
bin="${BLENDER:-/Applications/$app}"
if [[ ! -x "$bin" ]]; then bin=".tools/$app"; fi
"$bin" -b --factory-startup --python-exit-code 1 -P blender/scripts/build_character.py -- "$@"
