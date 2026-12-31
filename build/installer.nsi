; Android Pad 模拟器 —— Windows 安装包脚本
; 用 Linux 版 makensis 直接编译：NSISDIR=... makensis -V2 build/installer.nsi

Unicode true
SetCompressor /SOLID lzma
SetCompressorDictSize 32

!define APP_NAME "Android Pad 模拟器"
!define APP_NAME_EN "AndroidPad"
!define APP_VERSION "1.7.1"
!define APP_PUBLISHER "Android Pad Team"
!define APP_EXE "Android Pad 模拟器.exe"
!define APP_REGKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\AndroidPad"
!define DEFAULT_DIR "E:\AndroidPad\App"

Name "${APP_NAME}"
BrandingText "${APP_NAME} ${APP_VERSION}"
OutFile "../dist/Android-Pad-Setup-${APP_VERSION}.exe"
InstallDir "${DEFAULT_DIR}"
InstallDirRegKey HKCU "Software\AndroidPad" "InstallDir"
RequestExecutionLevel user
ShowInstDetails show
ShowUninstDetails show

VIProductVersion "1.0.0.0"
VIAddVersionKey /LANG=2052 "ProductName" "${APP_NAME}"
VIAddVersionKey /LANG=2052 "FileDescription" "${APP_NAME} 安装程序"
VIAddVersionKey /LANG=2052 "FileVersion" "${APP_VERSION}"
VIAddVersionKey /LANG=2052 "ProductVersion" "${APP_VERSION}"
VIAddVersionKey /LANG=2052 "LegalCopyright" "${APP_PUBLISHER}"
VIAddVersionKey /LANG=2052 "CompanyName" "${APP_PUBLISHER}"

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"

!define MUI_ICON "../build/icon.ico"
!define MUI_UNICON "../build/icon.ico"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP_EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "立即启动 Android Pad 模拟器"
!define MUI_FINISHPAGE_SHOWREADME ""
!define MUI_FINISHPAGE_SHOWREADME_NOTCHECKED
!define MUI_WELCOMEPAGE_TITLE "欢迎安装 ${APP_NAME}"
!define MUI_WELCOMEPAGE_TEXT "这会在你的电脑上装一台 7:5 横置的 Android 平板模拟器。$\r$\n$\r$\n· 程序装到 E 盘（没有 E 盘会自动退到 D 盘或系统盘），系统镜像、虚拟硬盘、备份也默认放在 E:\AndroidPad$\r$\n· 首次启动会下载开源的虚拟机引擎与 Android 系统镜像（共约 2.3 GB）$\r$\n· 不需要管理员权限，也不会修改系统盘里的任何东西"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "SimpChinese"

Function .onInit
  ; 已装过就沿用原目录；否则默认 E 盘，没有 E 退 D 盘，都没有退系统盘
  ReadRegStr $0 HKCU "Software\AndroidPad" "InstallDir"
  ${If} $0 != ""
    StrCpy $INSTDIR $0
  ${ElseIf} ${FileExists} "E:\*.*"
    StrCpy $INSTDIR "E:\AndroidPad\App"
  ${ElseIf} ${FileExists} "D:\*.*"
    StrCpy $INSTDIR "D:\AndroidPad\App"
  ${Else}
    StrCpy $INSTDIR "$LOCALAPPDATA\Programs\AndroidPad"
  ${EndIf}
FunctionEnd

Section "主程序" SecMain
  SectionIn RO
  ; 覆盖安装前先关掉正在运行的实例，否则文件被占用
  nsExec::Exec 'taskkill /F /IM "${APP_EXE}"'
  Sleep 900

  SetOutPath "$INSTDIR"
  SetOverwrite on
  File /r "../dist/win-unpacked/*.*"
  File "/oname=$INSTDIR\app.ico" "../build/icon.ico"

  WriteRegStr HKCU "Software\AndroidPad" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${APP_REGKEY}" "DisplayName" "${APP_NAME}"
  WriteRegStr HKCU "${APP_REGKEY}" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "${APP_REGKEY}" "Publisher" "${APP_PUBLISHER}"
  WriteRegStr HKCU "${APP_REGKEY}" "DisplayIcon" "$INSTDIR\app.ico"
  WriteRegStr HKCU "${APP_REGKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${APP_REGKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${APP_REGKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${APP_REGKEY}" "NoRepair" 1

  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKCU "${APP_REGKEY}" "EstimatedSize" "$0"

  WriteUninstaller "$INSTDIR\Uninstall.exe"

  CreateDirectory "$SMPROGRAMS\Android Pad"
  CreateShortCut "$SMPROGRAMS\Android Pad\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\app.ico" 0
  CreateShortCut "$SMPROGRAMS\Android Pad\卸载 ${APP_NAME}.lnk" "$INSTDIR\Uninstall.exe"
  CreateShortCut "$DESKTOP\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\app.ico" 0
SectionEnd

Section "Uninstall"
  nsExec::Exec 'taskkill /F /IM "${APP_EXE}"'
  Sleep 900

  Delete "$DESKTOP\${APP_NAME}.lnk"
  Delete "$SMPROGRAMS\Android Pad\${APP_NAME}.lnk"
  Delete "$SMPROGRAMS\Android Pad\卸载 ${APP_NAME}.lnk"
  RMDir "$SMPROGRAMS\Android Pad"

  DeleteRegKey HKCU "${APP_REGKEY}"
  DeleteRegValue HKCU "Software\AndroidPad" "InstallDir"
  DeleteRegKey /ifempty HKCU "Software\AndroidPad"

  Delete "$INSTDIR\app.ico"
  RMDir /r "$INSTDIR"

  ; 数据目录单独问一句，避免误删几十 GB 的虚拟硬盘
  MessageBox MB_YESNO|MB_ICONQUESTION "是否同时删除数据目录里的系统镜像、虚拟硬盘和备份？（默认 E:\AndroidPad，老版本可能在 D:\AndroidPad）$\r$\n$\r$\n选「否」会保留，方便以后重装时直接接着用。" IDNO keepData
    RMDir /r "E:\AndroidPad"
    RMDir /r "D:\AndroidPad"
  keepData:
SectionEnd
