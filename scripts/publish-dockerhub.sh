#!/usr/bin/env bash
set -euo pipefail
version=${TAG#v}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/anonymous"
printf '{"auths":{}}' > "$work/anonymous/config.json"

inspect() {
  skopeo inspect --retry-times 3 --raw "docker://$1"
}
verify_public() {
  local target=$1 expected=$2
  for delay in 1 3 6 10 20; do
    if skopeo inspect --authfile "$work/anonymous/config.json" --raw "docker://$target" > "$work/result" &&
       [[ "$(skopeo manifest-digest "$work/result")" == "$expected" ]]; then
      echo "Verified $target $expected"
      return
    fi
    sleep "$delay"
  done
  echo "Unable to verify public digest for $target" >&2
  exit 1
}

images=(yochacha yochacha-origin)
for name in "${images[@]}"; do
  source="ghcr.io/kci-lnk/$name"
  inspect "$source:$version" > "$work/$name"
  jq -e '[.manifests[].platform | select(.os != "unknown") | .os + "/" + .architecture] | sort == ["linux/amd64","linux/arm64"]' "$work/$name"
  for arch in amd64 arm64; do
    child=$(jq -r --arg arch "$arch" '.manifests[] | select(.platform.architecture == $arch) | .digest' "$work/$name")
    skopeo inspect --retry-times 3 --config "docker://$source@$child" |
      jq -e --arg arch "$arch" --arg rev "$REVISION" '.architecture == $arch and .os == "linux" and .config.Labels["org.opencontainers.image.revision"] == $rev'
  done
  target="docker.io/kcilnk/$name:$version"
  if inspect "$target" >"$work/prior" 2>"$work/error"; then
    cmp "$work/prior" "$work/$name" || { echo "Refusing to replace $target" >&2; exit 1; }
  elif ! grep -Eiq 'manifest unknown|name unknown|manifest_unknown|not found' "$work/error"; then
    cat "$work/error" >&2
    exit 1
  fi
done

for name in "${images[@]}"; do
  digest=$(skopeo manifest-digest "$work/$name")
  target="docker.io/kcilnk/$name:$version"
  skopeo copy --all --preserve-digests --retry-times 3 "docker://ghcr.io/kci-lnk/$name@$digest" "docker://$target"
  verify_public "$target" "$digest"
done

if [[ "$(gh api "repos/$GITHUB_REPOSITORY/releases/latest" --jq .tag_name)" == "$TAG" ]]; then
  for name in "${images[@]}"; do
    digest=$(skopeo manifest-digest "$work/$name")
    target="docker.io/kcilnk/$name"
    skopeo copy --all --preserve-digests --retry-times 3 "docker://$target@$digest" "docker://$target:latest"
    verify_public "$target:latest" "$digest"
  done
fi
