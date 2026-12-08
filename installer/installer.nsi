; GPX Workbench installer (NSIS 3, Unicode).
; Usage:
;   makensis -DSRCDIR=<packaged app folder> -DOUTFILE=<setup.exe path> -DVERSION=<x.y.z> installer.nsi
; Installs for the current user only (no administrator rights needed), adds Start menu and
; optional desktop shortcuts, registers the program for .gpx files, and adds an uninstaller.

Unicode true
!include "MUI2.nsh"

!define APP     "GPX Workbench"
!define EXE     "GPX Workbench.exe"
!define PROGID  "GPXWorkbench.gpx"
!define REGKEY  "Software\GPXWorkbench"
!define UNINST  "Software\Microsoft\Windows\CurrentVersion\Uninstall\GPXWorkbench"

Name "${APP}"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\${APP}"
InstallDirRegKey HKCU "${REGKEY}" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "${APP}"
VIAddVersionKey "FileDescription" "${APP} Setup"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "CompanyName" "StrikeLines"
VIAddVersionKey "LegalCopyright" "StrikeLines"

!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\${EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "Start ${APP}"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

!macro RefreshShell
  ; SHCNE_ASSOCCHANGED: tell Explorer that file associations changed
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

Section "${APP} (required)" SecMain
  SectionIn RO
  ; replace the program files of an earlier version; settings live elsewhere and are kept
  RMDir /r "$INSTDIR\resources"
  SetOutPath "$INSTDIR"
  File /r "${SRCDIR}/*.*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "${REGKEY}" "InstallDir" "$INSTDIR"
  CreateShortcut "$SMPROGRAMS\${APP}.lnk" "$INSTDIR\${EXE}"

  ; Apps & features entry
  WriteRegStr   HKCU "${UNINST}" "DisplayName"     "${APP}"
  WriteRegStr   HKCU "${UNINST}" "DisplayVersion"  "${VERSION}"
  WriteRegStr   HKCU "${UNINST}" "Publisher"       "StrikeLines"
  WriteRegStr   HKCU "${UNINST}" "DisplayIcon"     "$INSTDIR\${EXE},0"
  WriteRegStr   HKCU "${UNINST}" "InstallLocation" "$INSTDIR"
  WriteRegStr   HKCU "${UNINST}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${UNINST}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST}" "NoRepair" 1

  ; Make the program known to Windows as a handler for .gpx (it then appears under "Open with")
  WriteRegStr HKCU "Software\Classes\${PROGID}" "" "GPX File"
  WriteRegStr HKCU "Software\Classes\${PROGID}\DefaultIcon" "" "$INSTDIR\${EXE},0"
  WriteRegStr HKCU "Software\Classes\${PROGID}\shell\open\command" "" '"$INSTDIR\${EXE}" "%1"'
  WriteRegStr HKCU "Software\Classes\Applications\${EXE}" "FriendlyAppName" "${APP}"
  WriteRegStr HKCU "Software\Classes\Applications\${EXE}\shell\open\command" "" '"$INSTDIR\${EXE}" "%1"'
  WriteRegStr HKCU "Software\Classes\Applications\${EXE}\SupportedTypes" ".gpx" ""
  WriteRegStr HKCU "Software\Classes\.gpx\OpenWithProgids" "${PROGID}" ""
  !insertmacro RefreshShell
SectionEnd

Section "Open .gpx files with ${APP}" SecAssoc
  WriteRegStr HKCU "Software\Classes\.gpx" "" "${PROGID}"
  !insertmacro RefreshShell
SectionEnd

Section "Desktop shortcut" SecDesktop
  CreateShortcut "$DESKTOP\${APP}.lnk" "$INSTDIR\${EXE}"
SectionEnd

!insertmacro MUI_FUNCTION_DESCRIPTION_BEGIN
  !insertmacro MUI_DESCRIPTION_TEXT ${SecMain} "The program files, a Start menu shortcut and an uninstaller."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecAssoc} "Double-clicking a .gpx file opens it in ${APP}."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecDesktop} "Adds a shortcut to the desktop."
!insertmacro MUI_FUNCTION_DESCRIPTION_END

Section "Uninstall"
  Delete "$SMPROGRAMS\${APP}.lnk"
  Delete "$DESKTOP\${APP}.lnk"

  ; give .gpx back only if it still points at this program
  ReadRegStr $0 HKCU "Software\Classes\.gpx" ""
  StrCmp $0 "${PROGID}" 0 +2
    DeleteRegValue HKCU "Software\Classes\.gpx" ""
  DeleteRegValue HKCU "Software\Classes\.gpx\OpenWithProgids" "${PROGID}"
  DeleteRegKey HKCU "Software\Classes\${PROGID}"
  DeleteRegKey HKCU "Software\Classes\Applications\${EXE}"
  DeleteRegKey HKCU "${UNINST}"
  DeleteRegKey HKCU "${REGKEY}"
  !insertmacro RefreshShell

  ; remove only what the installer put there
  RMDir /r "$INSTDIR\resources"
  RMDir /r "$INSTDIR\locales"
  RMDir /r "$INSTDIR\sample"
  Delete "$INSTDIR\*.exe"
  Delete "$INSTDIR\*.dll"
  Delete "$INSTDIR\*.pak"
  Delete "$INSTDIR\*.bin"
  Delete "$INSTDIR\*.dat"
  Delete "$INSTDIR\*.json"
  Delete "$INSTDIR\*.html"
  Delete "$INSTDIR\*.md"
  Delete "$INSTDIR\LICENSE"
  Delete "$INSTDIR\version"
  RMDir "$INSTDIR"
SectionEnd
