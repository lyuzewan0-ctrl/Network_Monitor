Unicode true
RequestExecutionLevel user
!include "MUI2.nsh"
!include "x64.nsh"
!define PRODUCT "Network Monitor Desktop"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\NetworkMonitorDesktop"
!define WV "Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
Name "Network Monitor"
OutFile "${STAGE}\${SETUP}"
InstallDir "$LOCALAPPDATA\Programs\Network Monitor Desktop"
SetCompressor /SOLID lzma
VIProductVersion "1.0.2.0"
VIAddVersionKey "FileDescription" "Network Monitor Desktop"
VIAddVersionKey "FileVersion" "1.0.2"
VIAddVersionKey "LegalCopyright" "Network Monitor contributors"
!define MUI_ICON "${STAGE}\monitor.ico"
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "SimpChinese"
LangString failure ${LANG_ENGLISH} "Setup stopped. Check WebView2, backups, disk space and running services."
LangString failure ${LANG_SIMPCHINESE} "安装未完成。请检查 WebView2、备份、磁盘空间和正在运行的服务。"
Function .onInit
  ${IfNot} ${RunningX64}
    Abort
  ${EndIf}
FunctionEnd
Section
  SetShellVarContext current
  ReadRegStr $0 HKLM "${WV}" "pv"
  ${If} $0 == ""
    ReadRegStr $0 HKCU "${WV}" "pv"
  ${EndIf}
  ${If} $0 == ""
  ${OrIf} $0 == "0.0.0.0"
    InitPluginsDir
    File /oname=$PLUGINSDIR\MicrosoftEdgeWebview2Setup.exe "${BOOT}"
    ExecWait '"$PLUGINSDIR\MicrosoftEdgeWebview2Setup.exe" /silent /install' $0
    IfErrors failed
    StrCmp $0 0 +2
      Goto failed
  ${EndIf}
  IfFileExists "$INSTDIR\Network Monitor.exe" 0 deploy
    ClearErrors
    ExecWait '"$INSTDIR\Network Monitor.exe" --upgrade' $0
    IfErrors failed
    StrCmp $0 0 deploy failed
  deploy:
    SetOutPath "$INSTDIR"
    File /r "${STAGE}\Network Monitor\*"
    WriteUninstaller "$INSTDIR\Uninstall.exe"
    CreateShortcut "$SMPROGRAMS\Network Monitor Desktop.lnk" "$INSTDIR\Network Monitor.exe"
    CreateShortcut "$DESKTOP\Network Monitor Desktop.lnk" "$INSTDIR\Network Monitor.exe"
    WriteRegStr HKCU "${KEY}" "DisplayName" "${PRODUCT}"
    WriteRegStr HKCU "${KEY}" "DisplayVersion" "1.0.2"
    WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\Network Monitor.exe"
    WriteRegStr HKCU "${KEY}" "InstallLocation" "$INSTDIR"
    WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
    WriteRegDWORD HKCU "${KEY}" "NoModify" 1
    WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
    IfSilent done
    Exec '"$INSTDIR\Network Monitor.exe"'
    Goto done
  failed:
    MessageBox MB_ICONSTOP|MB_OK "$(failure)" /SD IDOK
    SetErrorLevel 1
    Abort
  done:
SectionEnd
Section "Uninstall"
  SetShellVarContext current
  IfFileExists "$INSTDIR\Network Monitor.exe" 0 remove
    ClearErrors
    ExecWait '"$INSTDIR\Network Monitor.exe" --uninstall' $0
    IfErrors blocked
    StrCmp $0 0 remove blocked
  blocked:
    SetErrorLevel 1
    Abort
  remove:
    ClearErrors
    !include "${STAGE}\cleanup.nsh"
    IfFileExists "$INSTDIR\Network Monitor.exe" blocked
    IfFileExists "$INSTDIR\app\node.exe" blocked
    IfFileExists "$INSTDIR\WebView2Loader.dll" blocked
    IfFileExists "$INSTDIR\Microsoft.Web.WebView2.Core.dll" blocked
    IfFileExists "$INSTDIR\Microsoft.Web.WebView2.WinForms.dll" blocked
    ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCT}"
    StrCmp $0 '"$INSTDIR\Network Monitor.exe" --login' 0 +2
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${PRODUCT}"
    DeleteRegKey HKCU "${KEY}"
    Delete "$INSTDIR\User\loginSet"
    Delete "$SMPROGRAMS\Network Monitor Desktop.lnk"
    Delete "$DESKTOP\Network Monitor Desktop.lnk"
    Delete "$INSTDIR\Uninstall.exe"
    RMDir "$INSTDIR"
SectionEnd
