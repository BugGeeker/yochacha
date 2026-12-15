"""Synchronize public repository descriptions after a Docker Hub release."""
import json
import os
import urllib.request


def request(path, payload, token=None):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(
        "https://hub.docker.com/v2/" + path,
        data=json.dumps(payload).encode(),
        headers=headers,
        method="PATCH" if token else "POST",
    )
    with urllib.request.urlopen(req, timeout=30) as response:
        return json.load(response)


def publish():
    auth = request("auth/token", {
        "identifier": "kcilnk", "secret": os.environ.pop("DOCKERHUB_TOKEN")
    })["access_token"]
    repo = "https://github.com/kci-lnk/yochacha"
    version = os.environ["TAG"].removeprefix("v")
    for name, summary, guide in [
        ("yochacha", "Self-hosted photo and video library with private collections, encryption and continuous scrolling.",
         f"""主服务内置 FFmpeg、FFprobe 和加密媒体回源，支持简体中文、繁體中文、日本語、한국어和 English。

## 本机快速启动 · Local quick start

```sh
docker run -d --name yochacha -p 127.0.0.1:4380:4380 -v yochacha-library:/data -e YOCHACHA_LOCAL_SETUP=1 -e YOCHACHA_SECURE=0 kcilnk/yochacha:{version}
docker exec yochacha cat /data/setup-token
```

Open http://127.0.0.1:4380 to create your administrator account. For remote access, configure HTTPS and set `YOCHACHA_SECURE=1`.

**请另存原件。** 优化可能有损，验证后可能会回收库内原件。Keep independent backups of originals before importing. See the [installation guide]({repo}/blob/main/deploy/install.md)."""),
        ("yochacha-origin", "Optional standalone encrypted media origin for Yochacha. Requires the gallery service.",
         f"""仅适用于独立回源部署。普通安装使用 [kcilnk/yochacha](https://hub.docker.com/r/kcilnk/yochacha) 即可。

Use the same version as the gallery. Mount the media directory read-only, share the publication socket and forward only `/media/v1/` over HTTPS. See the [CDN setup guide]({repo}/blob/main/deploy/cdn/README.md)."""),
    ]:
        body = f"""# Yochacha 私匣

{summary}

**linux/amd64 · linux/arm64** · `{version}` · `latest`

```sh
docker pull kcilnk/{name}:{version}
```

{guide}

[GitHub]({repo}) · [Releases]({repo}/releases) · [AGPL-3.0]({repo}/blob/main/LICENSE)
"""
        request(f"repositories/kcilnk/{name}/",
                {"description": summary, "full_description": body}, auth)
        print(f"Updated kcilnk/{name}")


if __name__ == "__main__":
    publish()
