# Requires two unsigned TEST_BUILD installers, never touches the production profile.
param([string]$First,[string]$Second,[switch]$Interactive)
$ErrorActionPreference='Stop'
$root = Join-Path $env:LOCALAPPDATA 'Yochacha-Lab2'
$key='HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Yochacha-Lab2'
$title='私匣 · 安装测试'
$desktop=Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) "$title.lnk"
$startup=Join-Path ([Environment]::GetFolderPath('Startup')) 'Yochacha-Lab2.lnk'
$menu=Join-Path ([Environment]::GetFolderPath('Programs')) "$title.lnk"
function Assert-LabAbsent {
    foreach ($path in @($root,$key,$desktop,$startup,$menu)) {
        if (Test-Path -LiteralPath $path) {throw "Unexpected existing lab item $path"}
    }
}
Assert-LabAbsent
if ((New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Use an unelevated session' }
function Get-LabInstaller($file,$expected) {
    $item=Get-Item -LiteralPath $file
    if ($item.VersionInfo.ProductName -cne $title -or $item.VersionInfo.FileVersion -ne $expected) {
        throw "Expected an isolated installer probe $expected"
    }
    $item.FullName
}
$First=Get-LabInstaller $First '0.0.1'
$Second=Get-LabInstaller $Second '0.0.2'
function Install-LabPackage($file,$expected,[switch]$ShowOptions) {
    $params=@{ FilePath=$file; Wait=$true; PassThru=$true }
    if (!$ShowOptions) { $params.ArgumentList='/S' }
    $p=Start-Process @params
    if ($p.ExitCode -ne 0 -or (Get-Content "$root\App\.yochacha-app" -Raw) -ne $expected) { throw "Install $expected failed $($p.ExitCode)" }
    $registration=Get-ItemProperty -LiteralPath $key
    if ($registration.Publisher -cne 'KCI-LNK' -or $registration.DisplayVersion -ne $expected) {throw 'Unexpected test app registration'}
    if (!(Test-Path -LiteralPath $menu) -or (Test-Path -LiteralPath $startup)) {throw 'Unexpected menu or startup shortcut state'}
    "Installed $expected"
}
function Uninstall-LabPackage {
    $p=Start-Process "$root\App\Uninstall.exe" -ArgumentList '/S' -Wait -PassThru
    for ($i=0; $i -lt 300 -and ((Test-Path "$root\App") -or (Test-Path $key)); $i++) {
        Start-Sleep -Milliseconds 100
    }
    if ($p.ExitCode -ne 0 -or (Test-Path "$root\App") -or (Test-Path $key) -or (Test-Path -LiteralPath $menu)) { throw 'Uninstall failed' }
    'Removed app'
}
if ($Interactive) {
    $shell=New-Object -ComObject WScript.Shell
    $null=Read-Host '1/3 按回车打开测试安装包。请截图首页，然后点「取消」并确认取消'
    $cancel=Start-Process $First -Wait -PassThru
    if ($cancel.ExitCode -ne 1) {throw "Expected user cancellation, got $($cancel.ExitCode)"}
    Assert-LabAbsent
    'PASS cancelled before install, no lab profile, registration or shortcuts'
    $null=Read-Host '2/3 按回车重新打开。保留桌面快捷方式勾选，登录启动保持关闭，点击安装并完成'
}
Install-LabPackage $First '0.0.1' -ShowOptions:$Interactive
if ($Interactive) {
    if (!(Test-Path -LiteralPath $desktop)) {throw 'Missing test desktop shortcut'}
    $link=$shell.CreateShortcut($desktop)
    if ($link.TargetPath -ne "$root\App\YochachaTray.exe" -or $link.Arguments) {throw 'Wrong lab shortcut target'}
    $owned=(Get-FileHash -LiteralPath $desktop).Hash
}
$null=New-Item -ItemType Directory "$root\Library"
$samples=@("$root\Library\sample.txt","$root\desktop.txt")
$samples | ForEach-Object { Set-Content $_ ([guid]::NewGuid()) }
$before=(Get-FileHash $samples).Hash -join ':'
Install-LabPackage $Second '0.0.2'
$down=Start-Process $First -ArgumentList '/S' -Wait -PassThru
if ($down.ExitCode -ne 55 -or (Get-Content "$root\App\.yochacha-app" -Raw) -ne '0.0.2' -or
    (Get-ItemProperty -LiteralPath $key).DisplayVersion -ne '0.0.2') {throw "Downgrade check failed $($down.ExitCode)"}
'PASS downgrade blocked, 0.0.2 retained'
if ($Interactive -and (Get-FileHash -LiteralPath $desktop).Hash -ne $owned) {throw 'Desktop shortcut changed'}
Uninstall-LabPackage
if (Test-Path -LiteralPath $desktop) {throw 'Unexpected leftover lab shortcut'}
if ($Interactive) {
    'PASS silent upgrade preserved desktop link, uninstall removed it'
    $null=Read-Host '3/3 按回车创建临时同名快捷方式。确认桌面选项已禁用，登录启动保持关闭，点击安装并完成'
    if (Test-Path -LiteralPath $desktop) {throw 'Desktop shortcut appeared before fixture creation'}
    $other=$shell.CreateShortcut($desktop)
    $other.TargetPath=Join-Path $env:WINDIR 'explorer.exe'
    $other.Description=[guid]::NewGuid().ToString()
    $other.Save()
    $foreign=(Get-FileHash -LiteralPath $desktop).Hash
}
try {
    Install-LabPackage $Second '0.0.2' -ShowOptions:$Interactive
    if ($Interactive -and (Get-FileHash -LiteralPath $desktop).Hash -ne $foreign) {throw 'Foreign shortcut changed on install'}
    Uninstall-LabPackage
    if ($Interactive -and (Get-FileHash -LiteralPath $desktop).Hash -ne $foreign) {throw 'Foreign shortcut changed on uninstall'}
    if ($Interactive) {'PASS same-name foreign desktop link retained through install and uninstall'}
} finally {
    if ($Interactive -and (Test-Path -LiteralPath $desktop) -and (Get-FileHash -LiteralPath $desktop).Hash -eq $foreign) {
        Remove-Item -LiteralPath $desktop
    }
}
if (((Get-FileHash $samples).Hash -join ':') -ne $before) { throw 'Sample mismatch' }
Remove-Item -LiteralPath $samples
[IO.Directory]::Delete("$root\Library")
[IO.Directory]::Delete($root)
Assert-LabAbsent
'PASS unelevated, retained configuration and sample, lab cleaned up'
