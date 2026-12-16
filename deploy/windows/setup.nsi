Unicode true
RequestExecutionLevel user
ManifestDPIAware true
SetCompressor /FINAL zlib
!include "MUI2.nsh"
!include "x64.nsh"
!include "WinVer.nsh"
!include "WordFunc.nsh"
!ifdef TEST_BUILD
!define Product "Yochacha-Lab2"
!define Title "私匣 · 安装测试"
!else
!define Product "Yochacha"
!define Title "Yochacha 私匣"
!endif
!define Root "$LOCALAPPDATA\${Product}"
!define App "${Root}\App"
!define Key "Software\Microsoft\Windows\CurrentVersion\Uninstall\${Product}"
!define Publisher "KCI-LNK"
!define CopyrightText "Copyright © 2026 ${Publisher}"
Name "${Title}"
Caption "${Title} · 安装向导"
UninstallCaption "${Title} · 卸载向导"
BrandingText "${CopyrightText}"
OutFile "${OUTPUT}"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "${Title}"
VIAddVersionKey "FileDescription" "${Title} Windows x64"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "CompanyName" "${Publisher}"
VIAddVersionKey "LegalCopyright" "${CopyrightText}"
!define MUI_ICON "..\..\apps\windows\Yochacha.ico"
!define MUI_UNICON "..\..\apps\windows\Yochacha.ico"
!include "options.nsh"
Page custom ShowOptions AcceptOptions
!define MUI_PAGE_HEADER_TEXT "正在安装私匣"
!define MUI_PAGE_HEADER_SUBTEXT "${WizardSubtitle}"
!insertmacro MUI_PAGE_INSTFILES
Page custom ShowComplete FinishInstall
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
SetFont /LANG=2052 "Microsoft YaHei UI" 9

!macro LockInstaller
  SetShellVarContext current
  SetRegView 64
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Local\${Product}.Installer") p.r1 ?e'
  Pop $0
  ${If} $1 == 0
  ${OrIf} $0 == 183
    SetErrorLevel 41
    Abort
  ${EndIf}
!macroend
Function .onInit
  SetAutoClose true
  ${IfNot} ${IsNativeAMD64}
  ${OrIfNot} ${AtLeastWin10}
    MessageBox MB_ICONSTOP "需要 Windows 10 或 11 x64。"
    SetErrorLevel 48
    Abort
  ${EndIf}
  !insertmacro LockInstaller
  ReadRegStr $0 HKCU "${Key}" "DisplayVersion"
  ${VersionCompare} "$0" "${VERSION}" $1
  ${If} $1 == 1
    MessageBox MB_ICONSTOP "已安装较新版本，不能直接降级。" /SD IDOK
    SetErrorLevel 55
    Abort
  ${EndIf}
FunctionEnd
Function un.onInit
  !insertmacro LockInstaller
FunctionEnd

!macro StopTray
  IfFileExists "${App}\*.*" 0 stopped
  IfFileExists "${App}\.yochacha-app" +3
    SetErrorLevel 127
    Abort "无法确认程序目录。"
  ClearErrors
  ExecWait '"${App}\YochachaTray.exe" --stop' $0
  ${If} ${Errors}
  ${OrIf} $0 != 0
    SetErrorLevel 68
    Abort "未能安全停止私匣，程序文件未替换。"
  ${EndIf}
  stopped:
!macroend

Section
  ; Do not begin an interactive install if the options page failed to load.
  ${IfNot} ${Silent}
  ${AndIf} $OptionsAccepted != 1
    SetErrorLevel 57
    Abort "尚未确认安装选项。"
  ${EndIf}
  ; Never accept /D overrides or recursively remove the library or user profile.
  ClearErrors
  StrCpy $INSTDIR "${App}"
  CreateDirectory "${Root}"
  ${If} ${Errors}
    SetErrorLevel 78
    Abort "安装中断，请检查文件占用和可用空间。"
  ${EndIf}
  IfFileExists "${App}\*.*" 0 stage
  IfFileExists "${App}\.yochacha-app" stage
    SetErrorLevel 81
  Abort "程序目录中有未知文件，请先检查。"
  stage:
  !insertmacro StopTray
  IfFileExists "${Root}\Previous\*.*" 0 +3
    SetErrorLevel 85
    Abort "上次升级未完成，请检查 Previous 目录。"
  ClearErrors
  GetTempFileName $2 "${Root}"
  ${If} ${Errors}
    SetErrorLevel 88
    Abort "安装中断，请检查文件占用和可用空间。"
  ${EndIf}
  Delete "$2"
  ${If} ${Errors}
    SetErrorLevel 90
    Abort "安装中断，请检查文件占用和可用空间。"
  ${EndIf}
  SetOutPath "$2"
  ${If} ${Errors}
    SetErrorLevel 92
    Abort "安装中断，请检查文件占用和可用空间。"
  ${EndIf}
  File /r "${PAYLOAD}\*"
  ${If} ${Errors}
    SetErrorLevel 94
    Abort "安装中断，请检查文件占用和可用空间。"
  ${EndIf}
  FileOpen $0 "$2\.yochacha-app" w
  ${If} ${Errors}
    SetErrorLevel 96
    Abort "安装中断，请检查文件占用和可用空间。"
  ${EndIf}
  FileWrite $0 "${VERSION}"
  FileClose $0
  WriteUninstaller "$2\Uninstall.exe"
  ${If} ${Errors}
    SetErrorLevel 100
    Abort "安装中断，请检查文件占用和可用空间。"
  ${EndIf}
  SetOutPath "${Root}"
  ${If} ${Errors}
    SetErrorLevel 102
    Abort "安装中断，请检查文件占用和可用空间。"
  ${EndIf}
  IfFileExists "${App}\.yochacha-app" 0 install
  Rename "${App}" "${Root}\Previous"
  ${If} ${Errors}
    SetErrorLevel 105
    Abort "安装中断，请检查文件占用和可用空间。"
  ${EndIf}
  install:
  Rename "$2" "${App}"
  IfErrors 0 installed
  Rename "${Root}\Previous" "${App}"
    SetErrorLevel 111
  Abort "安装中断，请检查磁盘空间及文件占用。"
  installed:
  SetOutPath "${App}"
  Call ApplyOptions
  CreateShortcut "$SMPROGRAMS\${Title}.lnk" "${App}\YochachaTray.exe"
  WriteRegStr HKCU "${Key}" "DisplayName" "${Title}"
  WriteRegStr HKCU "${Key}" "Publisher" "${Publisher}"
  WriteRegStr HKCU "${Key}" "DisplayIcon" "${App}\YochachaTray.exe"
  WriteRegStr HKCU "${Key}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${Key}" "UninstallString" '"${App}\Uninstall.exe"'
  WriteRegDWORD HKCU "${Key}" "NoModify" 1
  WriteRegDWORD HKCU "${Key}" "NoRepair" 1
  IfFileExists "${Root}\Previous\.yochacha-app" 0 +2
    RMDir /r "${Root}\Previous"
  StrCpy $Installed 1
SectionEnd

Section "Uninstall"
  !insertmacro StopTray
  Call un.RemoveOptions
  SetOutPath "$TEMP"
  RMDir /r "${App}"
  IfFileExists "${App}\*.*" 0 +3
    SetErrorLevel 131
    Abort "仍有文件被占用。"
  Delete "$SMPROGRAMS\${Title}.lnk"
  DeleteRegKey HKCU "${Key}"
SectionEnd
