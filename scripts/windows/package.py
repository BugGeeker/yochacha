"""Build an offline current-user installer from a locked service and web build."""
import argparse
import hashlib
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import tarfile
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[2]
os.chdir(ROOT)
WIN = os.name == 'nt'
VERSION = re.search(r'^version = "([0-9.]+)"', Path('Cargo.toml').read_text(encoding='utf-8'), re.M)[1]
CACHE = Path('target/media-sources')
NSIS = os.getenv('MAKENSIS') or shutil.which('makensis') or r'C:\Program Files (x86)\NSIS\makensis.exe'


def digest(path):
    with path.open('rb') as f:
        h = hashlib.sha256()
        for chunk in iter(lambda: f.read(1048576), b''):
            h.update(chunk)
        return h.hexdigest()


def fetch():
    CACHE.mkdir(parents=True, exist_ok=True)
    for lock in ['scripts/windows/media.lock', 'scripts/media/pdf.lock']:
        for line in Path(lock).read_text(encoding='utf-8').splitlines():
            expected, name, url = line.split()
            if lock == 'scripts/media/pdf.lock' and name != 'fonts':
                continue
            path = CACHE / url.split('/')[-1]
            if not path.exists():
                part = path.with_suffix('.part')
                subprocess.run(['curl', '--proto', '=https', '--proto-redir', '=https',
                                '-fsSL', '--retry', '3', '-o', part, url], check=True)
                if digest(part) != expected:
                    raise ValueError('Invalid download: ' + name)
                part.replace(path)
            if digest(path) != expected:
                raise ValueError('Invalid cache: ' + name)
            yield name, path


def media(dest):
    sources = dict(fetch())
    tools = dest / 'bin'
    licenses = dest / 'licenses'
    tools.mkdir()
    licenses.mkdir()
    subprocess.run([shutil.which('7zz') or '7z', 'e', '-y', '-o' + str(tools),
                    sources['ffmpeg'], '*/bin/ffmpeg.exe', '*/bin/ffprobe.exe', '*/LICENSE'], check=True)
    (tools / 'LICENSE').rename(licenses / 'ffmpeg.txt')
    exe = (tools / 'ffmpeg.exe').read_bytes()
    for codec in (b'libsvtav1', b'libx264'):
        if codec not in exe:
            raise ValueError('Missing encoder ' + codec.decode())
    with zipfile.ZipFile(sources['poppler-win']) as z:
        for f in z.namelist():
            if f.endswith('/'):
                continue
            path = f.split('/', 1)[1]
            if path.startswith('Library/bin/') and path.endswith(('.dll', '/pdfinfo.exe', '/pdftoppm.exe')):
                out = tools / Path(path).name
            elif path.startswith('share/poppler/'):
                out = dest / path
            else:
                continue
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_bytes(z.read(f))
    fonts = dest / 'share/poppler/fonts'
    fonts.mkdir(exist_ok=True)
    mapping = Path('scripts/media/pdf.sh').read_text(encoding='utf-8').split("<<'FONTS'\n")[1].split('\nFONTS')[0]
    for source, files in [('fonts', ['LICENSE', 'COPYING']), ('poppler', ['COPYING', 'COPYING3'])]:
        with tarfile.open(sources[source]) as archive:
            members = {m.name.split('/', 1)[-1]: m for m in archive if m.isfile()}
            for name in files:
                (licenses / (source + '-' + name)).write_bytes(archive.extractfile(members[name]).read())
            if source == 'fonts':
                for line in mapping.splitlines():
                    src, target = line.split()
                    m = members['fonts/' + src + '.t1']
                    (fonts / (target + '.pfb')).write_bytes(archive.extractfile(m).read())
    for file in ['scripts/windows/media.lock', 'scripts/media/pdf.lock', 'packages/ui/src/shadcn-vue/LICENSE']:
        shutil.copy(file, licenses / ('shadcn-vue.txt' if file.endswith('LICENSE') else Path(file).name))
    if not (dest / 'share/poppler/cMap/Adobe-GB1/UniGB-UTF16-H').is_file():
        raise ValueError('Missing poppler data')


def tray(dest, lab):
    csc = Path(os.environ['WINDIR']) / 'Microsoft.NET/Framework64/v4.0.30319/csc.exe' if WIN else 'mcs'
    options = ['-target:winexe', '-platform:x64', '-optimize', '-codepage:65001',
               '-win32icon:' + str(ROOT / 'apps/windows/Yochacha.ico'), '-r:System.Drawing.dll',
               '-r:System.Management.dll', '-r:System.Windows.Forms.dll', '-r:Microsoft.CSharp.dll',
               '-out:' + str(dest / 'YochachaTray.exe')]
    if lab:
        options.append('-define:TEST_BUILD')
    sources = sorted((ROOT / 'apps/windows').glob('*.cs'))
    subprocess.run([csc, *options, *sources], check=True)
    if lab:
        # Keep the console test harness outside the installer payload.
        with tempfile.TemporaryDirectory(dir='target') as temp:
            checks = Path(temp).resolve() / 'TrayChecks.exe'
            references = [opt for opt in options if opt.startswith('-r:')]
            subprocess.run([csc, '-target:exe', '-platform:x64', '-codepage:65001', '-main:TrayChecks',
                            '-out:' + str(checks), *references, *sources, ROOT / 'scripts/windows/TrayChecks.cs'], check=True)
            subprocess.run([checks] if WIN else ['mono', checks], check=True)


def check_x64(file):
    with file.open('rb') as stream:
        stream.seek(60)
        stream.seek(struct.unpack('<I', stream.read(4))[0])
        if stream.read(6) != b'PE\0\0\x64\x86':
            raise ValueError('Not Windows AMD64: ' + str(file))


def setup(payload, out, version, lab, probe=False):
    manifest = payload / '.yochacha-files'
    files = {'.yochacha-files', '.yochacha-app', 'Uninstall.exe'}
    files.update(str(item.relative_to(payload)).replace('/', '\\') for item in payload.rglob('*'))
    manifest.write_text('\n'.join(sorted(files)), encoding='utf-8')
    switch = '/' if WIN else '-'
    defs = ['VERSION=' + version, 'OUTPUT=' + str(out.resolve()), 'PAYLOAD=' + str(payload.resolve())]
    if lab:
        defs.append('TEST_BUILD')
    if probe:
        defs.append('INSTALLER_PROBE')
    subprocess.run([NSIS, switch + 'V2', switch + 'INPUTCHARSET', 'UTF8', *[switch + 'D' + x for x in defs],
                    ROOT / 'deploy/windows/setup.nsi'], check=True)
    print(digest(out), out.name)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--service', type=Path, default=Path('target/release/yochacha.exe'))
    parser.add_argument('--lab', action='store_true', help='Use a separate application identity for tests')
    parser.add_argument('--probe', action='store_true', help='Build two minimal installer fixtures')
    args = parser.parse_args()
    Path('target').mkdir(exist_ok=True)
    out = Path('dist/windows-lab' if args.lab or args.probe else 'dist')
    out.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory(dir='target') as d:
        dest = Path(d)
        tray(dest, args.lab or args.probe)
        if args.probe:
            for i in (1, 2):
                setup(dest, out / f'{i}.exe', '0.0.' + str(i), True, probe=True)
            return
        if not Path('apps/web/dist/index.html').is_file():
            raise ValueError('Build apps/web first')
        shutil.copy(args.service, dest / 'yochacha.exe')
        shutil.copytree('apps/web/dist', dest / 'web')
        shutil.copy('LICENSE', dest)
        media(dest)
        for file in dest.rglob('*.exe'):
            check_x64(file)
        installer = out / f'yochacha-{VERSION}-windows-amd64.exe'
        setup(dest, installer, VERSION, args.lab)
        subprocess.run([shutil.which('7zz') or '7z', 't', installer], check=True)
        installer.with_suffix('.exe.sha256').write_bytes(
            f'{digest(installer)}  {installer.name}\n'.encode('ascii')
        )


if __name__ == '__main__':
    main()
