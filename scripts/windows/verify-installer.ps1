# Run only on a clean Windows runner. The installer never launches the tray in silent mode.
param([string]$Migration)
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:LOCALAPPDATA 'Yochacha'
$app = Join-Path $root 'App'
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Yochacha'
if ((Test-Path -LiteralPath $root) -or (Test-Path -LiteralPath $key)) {
    throw 'Existing Windows installation or profile. Stopping without changes.'
}
$files = @(Get-ChildItem -LiteralPath dist -File -Filter 'yochacha-*-windows-amd64.exe')
if ($files.Count -ne 1) {throw 'Expected exactly one Windows installer'}
$installer = $files[0]
$version = $installer.VersionInfo.FileVersion
if ($installer.Name -ne "yochacha-$version-windows-amd64.exe" -or $installer.VersionInfo.CompanyName -cne 'KCI-LNK') {
    throw 'Wrong Windows package version or publisher'
}
$checksum = Get-Content -LiteralPath ($installer.FullName + '.sha256') -Raw
if ($checksum.TrimEnd() -ne ((Get-FileHash -LiteralPath $installer.FullName).Hash + '  ' + $installer.Name)) {
    throw 'Windows installer checksum mismatch'
}
$process = Start-Process -FilePath $installer.FullName -ArgumentList '/S' -Wait -PassThru
if ($process.ExitCode -ne 0) {throw "Installer failed with exit code $($process.ExitCode)"}
$registration = Get-ItemProperty -LiteralPath $key
if ($registration.DisplayVersion -ne $version -or $registration.Publisher -cne 'KCI-LNK' -or
    (Get-Content -LiteralPath "$app\.yochacha-app" -Raw) -ne $version) {throw 'Windows registration mismatch'}
foreach ($file in @('YochachaTray.exe','yochacha.exe','Uninstall.exe','web\index.html',
                    'bin\ffmpeg.exe','bin\ffprobe.exe','bin\pdfinfo.exe','bin\pdftoppm.exe')) {
    if (!(Test-Path -LiteralPath (Join-Path $app $file) -PathType Leaf)) {throw "Missing installed file $file"}
}
if ($Migration) {
    node scripts/windows/migration.mjs relay $Migration $app
    if ($LASTEXITCODE) {throw 'Windows migration failed'}
} else {
    node scripts/windows/smoke.mjs $app
    if ($LASTEXITCODE) {throw 'Windows package smoke test failed'}
    node scripts/windows/recovery.mjs $app
    if ($LASTEXITCODE) {throw 'Windows recovery test failed'}
}
if ((Test-Path "$root\desktop.txt") -or (Test-Path "$root\Library")) {throw 'Unexpected first launch'}
"Verified Windows x64 installer $version"
