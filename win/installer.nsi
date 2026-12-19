; Inkleaf for Windows: per-user installer (no administrator rights needed)
Unicode true
!include "MUI2.nsh"
!define VERSION "2.1.2"
Name "Inkleaf"
OutFile "..\Inkleaf-Setup-${VERSION}.exe"
InstallDir "$LOCALAPPDATA\Programs\Inkleaf"
InstallDirRegKey HKCU "Software\Inkleaf" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "Inkleaf"
VIAddVersionKey "FileDescription" "Inkleaf setup"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "Inkleaf"

!define MUI_ICON "src\inkleaf.ico"
!define MUI_UNICON "src\inkleaf.ico"
!define MUI_FINISHPAGE_RUN "$INSTDIR\Inkleaf.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Start Inkleaf"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Section "Inkleaf"
  ; close a running copy so its files can be replaced
  nsExec::Exec 'taskkill /im Inkleaf.exe /f'
  SetOutPath "$INSTDIR"
  RMDir /r "$INSTDIR\www"
  File /r "dist\*.*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\Inkleaf.lnk" "$INSTDIR\Inkleaf.exe"
  CreateShortcut "$DESKTOP\Inkleaf.lnk" "$INSTDIR\Inkleaf.exe"
  WriteRegStr HKCU "Software\Inkleaf" "InstallDir" "$INSTDIR"
  !define UNINST "Software\Microsoft\Windows\CurrentVersion\Uninstall\Inkleaf"
  WriteRegStr HKCU "${UNINST}" "DisplayName" "Inkleaf"
  WriteRegStr HKCU "${UNINST}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINST}" "Publisher" "Inkleaf"
  WriteRegStr HKCU "${UNINST}" "DisplayIcon" "$INSTDIR\Inkleaf.exe"
  WriteRegStr HKCU "${UNINST}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${UNINST}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINST}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  nsExec::Exec 'taskkill /im Inkleaf.exe /f'
  Delete "$SMPROGRAMS\Inkleaf.lnk"
  Delete "$DESKTOP\Inkleaf.lnk"
  RMDir /r "$SMPROGRAMS\Inkleaf notes"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Inkleaf"
  DeleteRegKey HKCU "Software\Inkleaf"
  ; notes stay in %LOCALAPPDATA%\Inkleaf unless you delete that folder
SectionEnd
