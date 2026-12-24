"""Validate Yochacha's signed fnpack archive before uploading it."""
import base64
import hashlib
import io
import json
import re
from pathlib import PurePosixPath
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_archive(package):
    files = {}
    with tarfile.open(package, "r:gz") as archive:
        seen = set()
        for entry in archive:
            path = PurePosixPath(entry.name)
            require(not path.is_absolute() and ".." not in path.parts
                    and str(path) == entry.name and path not in seen, "Invalid path")
            seen.add(path)
            if entry.isdir():
                require(entry.mode & 0o001, "Inaccessible package directory " + entry.name)
                continue
            require(entry.isfile(), "Unexpected archive entry")
            files[entry.name] = archive.extractfile(entry).read()

    return files


def verify(package, fingerprint, version, platform):
    files = read_archive(package)
    cert = files.pop("META-INF/developer.crt")
    index = files.pop("META-INF/checksums.json")
    signature = json.loads(files.pop("META-INF/signature.json"))
    der = subprocess.check_output(["openssl", "x509", "-outform", "DER"], input=cert)
    require(hashlib.sha256(der).hexdigest() == fingerprint == signature["certificate_sha256"],
            "Unexpected signer")
    require(signature["version"] == 1 and signature["algorithm"] == "RSA-SHA256",
            "Unexpected signature format")
    subprocess.run(["openssl", "x509", "-noout", "-checkend", "0"], input=cert, check=True)
    with tempfile.TemporaryDirectory() as temp:
        public = Path(temp, "public.pem")
        raw = Path(temp, "signature.bin")
        public.write_bytes(subprocess.check_output(["openssl", "x509", "-noout", "-pubkey"], input=cert))
        raw.write_bytes(base64.b64decode(signature["signature"], validate=True))
        subprocess.run(["openssl", "dgst", "-sha256", "-verify", public, "-signature", raw],
                       input=b"FNPACK-SIGNATURE-V1\n" + fingerprint.encode() + b"\n" + index, check=True)

    inventory = json.loads(index)
    require(inventory["version"] == 1 and inventory["hash"] == "sha256", "Bad inventory")
    sums = {name: hashlib.sha256(data).hexdigest() for name, data in files.items()}
    for item in inventory["files"]:
        require(sums.pop(item["path"]) == item["sha256"], "Invalid package checksum")
    require(not sums, "Unsigned files")
    check_payload(files, version, platform)


def check_payload(files, version, platform):
    require(b"docker" not in (files["config/resource"] + files["manifest"]).lower(),
            "Unexpected Docker dependency")
    require(json.loads(files["config/resource"]) == {"api-scope": ["trim.file.sharedAccess"]},
            "Unexpected fnOS API permissions")
    require(b"export YOCHACHA_FPK=1" in files["cmd/main"], "Missing FPK feature flag")
    privilege = json.loads(files["config/privilege"])
    require(privilege == {"defaults": {"run-as": "package"}, "username": "yochacha",
                          "groupname": "yochacha"}, "Unexpected service privileges")
    require(b"export YOCHACHA_MEDIA=" in files["cmd/media"] and b'/media"' in files["cmd/main"],
            "Missing FPK media directory configuration")
    port = "${wizard_port}"
    for step in ("install", "config", "upgrade"):
        items = json.loads(files["wizard/" + step])[0]["items"]
        media, = [item for item in items if item.get("field") == "wizard_media_dir"]
        require(media["type"] == "text" and media["initValue"] == "",
                "Media override must be optional in " + step)
        ipv6, = [item for item in items if item.get("field") == "wizard_listen_ipv6"]
        require(ipv6["type"] == "checkbox" and ipv6["initValue"] == ""
                and [opt["value"] for opt in ipv6["options"]] == ["1"],
                "IPv6 must be opt-in in " + step)
        field, = [item for item in items if item.get("field") == "wizard_port"]
        require(field["type"] == "text" and field["initValue"] == "4380"
                and any(rule.get("required") for rule in field["rules"]), "Invalid port field")
        pattern, = [rule["pattern"] for rule in field["rules"] if "pattern" in rule]
        for value in ("1024", "4380", "65535", "", "0", "1023", "04400", "65536", "80/tcp"):
            require(bool(re.fullmatch(pattern, value)) == (value in ("1024", "4380", "65535")),
                    "Invalid port validation in " + step)
    require(b"wizard_port" in files["cmd/main"] and b"reconfigure" in files["cmd/config_callback"],
            "Port setting is not connected to the launcher")
    with tarfile.open(fileobj=io.BytesIO(files["app.tgz"]), mode="r:gz") as app:
        icon = json.load(app.extractfile("ui/config"))[".url"]["yochacha.main"]
        require(icon["type"] == "url" and icon["protocol"] == "http" and icon["port"] == port
                and icon["url"] == "/" and icon["noDisplay"] is False and icon["allUsers"] is True,
                "Missing desktop launcher")
        for size, source in [(64, "ICON.PNG"), (256, "ICON_256.PNG")]:
            path = "ui/" + icon["icon"].format(size)
            require(app.extractfile(path).read() == files[source], "Incorrect desktop icon")
        require(all("docker" not in PurePosixPath(name).parts for name in app.getnames()),
                "Unexpected Docker payload")
        require(app.getmember("web/index.html").size and app.getmember("start.sh").mode & 0o111,
                "Missing web UI or launcher")
        for entry in app:
            if entry.isdir():
                require(entry.mode & 0o001, "Inaccessible application directory " + entry.name)
        for path in ("share/poppler/cMap/Adobe-GB1/UniGB-UTF16-H",
                     "share/poppler/cMap/Adobe-Japan1/UniJIS-UTF16-H",
                     "share/poppler/fonts/n019003l.pfb", "licenses/media/pdf/pdf.lock",
                     "licenses/media/pdf/poppler-COPYING"):
            entry = app.getmember(path)
            require(entry.isfile() and entry.size > 0 and entry.mode & 0o004, "Missing or unreadable PDF resource " + path)
        launcher = app.extractfile("start.sh").read()
        require(b"YOCHACHA_PDF_DATA" in launcher and b"YOCHACHA_PDF_FONTS" in launcher,
                "PDF resources are not configured by the launcher")
        for name in ("yochacha", "yo-origin", "bin/ffmpeg", "bin/ffprobe", "bin/pdfinfo", "bin/pdftoppm"):
            entry = app.getmember(name)
            require(entry.isfile() and entry.mode & 0o111, "Invalid executable " + name)
            header = app.extractfile(entry).read(20)
            require(header[:6] == b"\x7fELF\x02\x01" and
                    int.from_bytes(header[18:20], "little") == (62 if platform == "x86" else 183),
                    "Wrong ELF architecture for " + name)
    lines = files["manifest"].decode().splitlines()
    for key, value in [("appname", "yochacha"), ("version", version), ("platform", platform),
                       ("desktop_uidir", "ui"), ("desktop_applaunchname", "yochacha.main"),
                       ("service_port", port), ("os_min_version", "1.2.1200"), ("checkport", "true")]:
        require([line.split("=", 1)[1].strip() for line in lines
                 if line.partition("=")[0].strip() == key] == [value], "Wrong " + key)


if __name__ == "__main__":
    verify(*sys.argv[1:])
