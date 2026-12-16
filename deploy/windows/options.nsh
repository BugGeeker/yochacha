!include "nsDialogs.nsh"
!include "Win\COM.nsh"

!define DesktopLink "$DESKTOP\${Title}.lnk"
!define StartupLink "$SMSTARTUP\${Product}.lnk"
!define TrayPath "${App}\YochachaTray.exe"
!define WizardSubtitle "${Title}  ${VERSION}"

Var DesktopBox
Var StartupBox
Var WantDesktop
Var WantStartup
Var LinkState
Var OptionsAccepted
Var Installed
!ifndef INSTALLER_PROBE
Var LaunchBox
!endif

; Resolve ownership by target, never by filename alone. Do not launch or
; resolve a broken link. Recheck when applying choices and on uninstall.
!macro CheckLink path
  StrCpy $LinkState "missing"
  ${If} ${FileExists} "${path}"
    StrCpy $LinkState "foreign"
    StrCpy $0 0
    StrCpy $1 0
    !insertmacro ComHlpr_CreateInProcInstance ${CLSID_ShellLink} ${IID_IShellLink} r0 ""
    ${If} $0 P<> 0
      ${IUnknown::QueryInterface} $0 '("${IID_IPersistFile}",.r1)'
      ${If} $1 P<> 0
        ${IPersistFile::Load} $1 '("${path}",0).r2'
        ${If} $2 = 0
          ${IShellLink::GetPath} $0 '(.r3,${NSIS_MAX_STRLEN},0,0).r2'
          ${If} $2 = 0
          ${AndIf} $3 == "${TrayPath}"
            StrCpy $LinkState "owned"
          ${EndIf}
        ${EndIf}
        ${IUnknown::Release} $1 ""
      ${EndIf}
      ${IUnknown::Release} $0 ""
    ${EndIf}
  ${EndIf}
!macroend

Function ShowOptions
  !insertmacro MUI_HEADER_TEXT "安装选项" "${WizardSubtitle}"
  nsDialogs::Create 1018
  Pop $4
  ${If} $4 == error
    MessageBox MB_ICONSTOP "无法显示安装选项。安装已取消。"
    SetErrorLevel 57
    Quit
  ${EndIf}
  ${NSD_CreateLabel} 0 0 100% 12u "安装位置"
  Pop $5
  SendMessage $5 ${WM_SETFONT} $mui.Header.Text.Font 1
  ${NSD_CreateText} 0 15u 100% 16u "${App}"
  Pop $5
  SendMessage $5 ${EM_SETREADONLY} 1 0
  ${NSD_CreateCheckBox} 0 49u 100% 15u "创建桌面快捷方式"
  Pop $DesktopBox
  ${NSD_CreateCheckBox} 0 71u 100% 15u "登录 Windows 时启动私匣"
  Pop $StartupBox
  !insertmacro CheckLink "${DesktopLink}"
  ${If} $LinkState == "foreign"
    EnableWindow $DesktopBox 0
    ${NSD_SetText} $DesktopBox "桌面有同名文件，将保留原文件"
  ${ElseIf} $LinkState == "owned"
    ${NSD_Check} $DesktopBox
  ${Else}
    ClearErrors
    ReadRegDWORD $5 HKCU "${Key}" "DesktopShortcut"
    ${If} ${Errors}
      ${NSD_Check} $DesktopBox
    ${EndIf}
  ${EndIf}
  !insertmacro CheckLink "${StartupLink}"
  ${If} $LinkState == "owned"
    ${NSD_Check} $StartupBox
  ${ElseIf} $LinkState == "foreign"
    EnableWindow $StartupBox 0
    ${NSD_SetText} $StartupBox "启动目录有同名文件，将保留原文件"
  ${EndIf}
  GetDlgItem $5 $HWNDPARENT 1
  ${If} ${FileExists} "${App}\.yochacha-app"
    SendMessage $5 ${WM_SETTEXT} 0 "STR:覆盖安装"
    ${NSD_CreateLabel} 0 105u 100% 34u "覆盖安装会短暂停止服务，图库和配置将保留。"
  ${Else}
    SendMessage $5 ${WM_SETTEXT} 0 "STR:安装"
    ${NSD_CreateLabel} 0 105u 100% 34u "首次启动时可选择图库位置。"
  ${EndIf}
  Pop $5
  nsDialogs::Show
FunctionEnd

Function AcceptOptions
  ${NSD_GetState} $DesktopBox $WantDesktop
  ${NSD_GetState} $StartupBox $WantStartup
  StrCpy $OptionsAccepted 1
FunctionEnd

Function ShowComplete
  ${If} $Installed != 1
    Abort
  ${EndIf}
  !insertmacro MUI_HEADER_TEXT "安装完成" "${WizardSubtitle}"
  nsDialogs::Create 1018
  Pop $4
  ${If} $4 == error
    MessageBox MB_ICONINFORMATION "安装完成。可从开始菜单打开私匣。"
    Abort
  ${EndIf}
  SendMessage $mui.Button.Next ${WM_SETTEXT} 0 "STR:完成"
  ShowWindow $mui.Button.Back ${SW_HIDE}
  ShowWindow $mui.Button.Cancel ${SW_HIDE}
  ; Align the only action to the right edge at the current dialog DPI.
  System::Call 'user32::GetWindowRect(p $mui.Button.Cancel, @r0)i.r1'
  ${If} $1 != 0
    System::Call 'user32::MapWindowPoints(p 0, p $HWNDPARENT, p r0, i 2)'
    System::Call '*$0(i .r1, i .r2)'
    System::Call 'user32::SetWindowPos(p $mui.Button.Next, p 0, i r1, i r2, i 0, i 0, i 0x15)'
  ${EndIf}
  ${NSD_CreateLabel} 0 6u 100% 14u "安装位置"
  Pop $5
  SendMessage $5 ${WM_SETFONT} $mui.Header.Text.Font 1
  ${NSD_CreateText} 0 21u 100% 16u "${App}"
  Pop $5
  SendMessage $5 ${EM_SETREADONLY} 1 0
  !ifdef INSTALLER_PROBE
    ${NSD_CreateLabel} 0 55u 100% 40u "测试包已安装。请点击「完成」，返回 PowerShell 继续验收。"
    Pop $5
  !else
    ${NSD_CreateCheckBox} 0 54u 100% 16u "启动私匣"
    Pop $LaunchBox
    ${NSD_Check} $LaunchBox
    ${NSD_CreateLabel} 0 85u 100% 32u "关闭浏览器后，私匣仍在系统托盘运行。"
    Pop $5
  !endif
  nsDialogs::Show
FunctionEnd

Function FinishInstall
  !ifndef INSTALLER_PROBE
    ${NSD_GetState} $LaunchBox $5
    ${If} $5 == ${BST_CHECKED}
      ClearErrors
      Exec '"${TrayPath}"'
      ${If} ${Errors}
        MessageBox MB_ICONEXCLAMATION "无法自动启动私匣。请从开始菜单打开。"
      ${EndIf}
    ${EndIf}
  !endif
FunctionEnd

!macro ApplyLink path choice args
  !insertmacro CheckLink "${path}"
  ClearErrors
  ${If} ${choice} == ${BST_CHECKED}
  ${AndIf} $LinkState == "missing"
    CreateShortcut "${path}" "${TrayPath}" "${args}" "${TrayPath}" 0
  ${ElseIf} ${choice} == ${BST_UNCHECKED}
  ${AndIf} $LinkState == "owned"
    Delete "${path}"
  ${EndIf}
  ${If} ${Errors}
    MessageBox MB_ICONEXCLAMATION "私匣已安装，但无法更新快捷方式。$\r$\n${path}" /SD IDOK
  ${EndIf}
!macroend

Function ApplyOptions
  ; Silent installations preserve the current user's choices.
  ${If} $OptionsAccepted == 1
    !insertmacro ApplyLink "${DesktopLink}" $WantDesktop ""
    ${If} $LinkState != "foreign"
      WriteRegDWORD HKCU "${Key}" "DesktopShortcut" $WantDesktop
    ${EndIf}
    !insertmacro ApplyLink "${StartupLink}" $WantStartup "--startup"
  ${EndIf}
FunctionEnd

Function un.RemoveOptions
  !insertmacro CheckLink "${DesktopLink}"
  ${If} $LinkState == "owned"
    Delete "${DesktopLink}"
  ${EndIf}
  !insertmacro CheckLink "${StartupLink}"
  ${If} $LinkState == "owned"
    Delete "${StartupLink}"
  ${EndIf}
FunctionEnd
