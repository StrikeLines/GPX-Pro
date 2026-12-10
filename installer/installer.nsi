; GPX Pro installer (NSIS 3, Unicode).
; Usage:
;   makensis -DSRCDIR=<packaged app folder> -DOUTFILE=<setup.exe path> -DVERSION=<x.y.z> installer.nsi
; Installs for the current user only (no administrator rights needed), adds Start menu and
;   optional desktop shortcuts, registers the program for .gpx files and for the chartplotter formats it
; imports (.adm, .usr, .hwr, .ht, .kmz; not .kml, which stays with Google Earth), and adds an uninstaller.

Unicode true
!include "MUI2.nsh"

!define APP     "GPX Pro"
!define EXE     "GPX Pro.exe"
!define PROGID  "GPXPro.gpx"
!define REGKEY  "Software\GPXPro"
!define UNINST  "Software\Microsoft\Windows\CurrentVersion\Uninstall\GPXPro"
; the program was called GPX Workbench before 1.5.0; an install of that is removed first
!define OLD_UNINST "Software\Microsoft\Windows\CurrentVersion\Uninstall\GPXWorkbench"
; installer and uninstaller icons (made from icon/icon.svg by icon/make-icons.sh)
!define MUI_ICON   "${__FILEDIR__}\..\icon\icon.ico"
!define MUI_UNICON "${__FILEDIR__}\..\icon\icon.ico"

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

; A file type GPX Pro can open: its own ProgID (GPXPro.<ext>) with a readable name, and an entry under
; "Open with" for the extension. Making it the default is a separate, optional section (SetDefault).
!macro RegisterType EXT DESC
  WriteRegStr HKCU "Software\Classes\GPXPro.${EXT}" "" "${DESC}"
  WriteRegStr HKCU "Software\Classes\GPXPro.${EXT}\DefaultIcon" "" "$INSTDIR\${EXE},0"
  WriteRegStr HKCU "Software\Classes\GPXPro.${EXT}\shell\open\command" "" '"$INSTDIR\${EXE}" "%1"'
  WriteRegStr HKCU "Software\Classes\Applications\${EXE}\SupportedTypes" ".${EXT}" ""
  WriteRegStr HKCU "Software\Classes\.${EXT}\OpenWithProgids" "GPXPro.${EXT}" ""
!macroend

!macro SetDefault EXT
  WriteRegStr HKCU "Software\Classes\.${EXT}" "" "GPXPro.${EXT}"
!macroend

; Give the extension back only if it still points at this program.
!macro UnregisterType EXT
  ReadRegStr $0 HKCU "Software\Classes\.${EXT}" ""
  StrCmp $0 "GPXPro.${EXT}" 0 +2
    DeleteRegValue HKCU "Software\Classes\.${EXT}" ""
  DeleteRegValue HKCU "Software\Classes\.${EXT}\OpenWithProgids" "GPXPro.${EXT}"
  DeleteRegKey /ifempty HKCU "Software\Classes\.${EXT}\OpenWithProgids"
  DeleteRegKey /ifempty HKCU "Software\Classes\.${EXT}"
  DeleteRegKey HKCU "Software\Classes\GPXPro.${EXT}"
!macroend

!macro RefreshShell
  ; SHCNE_ASSOCCHANGED: tell Explorer that file associations changed
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

; Silently run the GPX Workbench uninstaller, if that program is installed. It removes the old
; program files, shortcuts and .gpx registration; its settings folder is kept, and GPX Pro copies
; it on first start.
Function RemoveOldWorkbench
  ReadRegStr $1 HKCU "${OLD_UNINST}" "InstallLocation"
  StrCmp $1 "" done
  IfFileExists "$1\Uninstall.exe" 0 done
  DetailPrint "Removing the old GPX Workbench program"
  ExecWait '"$1\Uninstall.exe" /S _?=$1'
  Delete "$1\Uninstall.exe"
  RMDir "$1"
  done:
FunctionEnd

Section "${APP} (required)" SecMain
  SectionIn RO
  Call RemoveOldWorkbench
  ; replace the program files of an earlier version; settings live elsewhere and are kept
  RMDir /r "$INSTDIR\resources"
  SetOutPath "$INSTDIR"
  File /r "${SRCDIR}\*.*"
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
  !insertmacro RegisterType adm "Garmin ADM User Data"
  !insertmacro RegisterType usr "Lowrance USR User Data"
  !insertmacro RegisterType hwr "Humminbird Waypoints"
  !insertmacro RegisterType ht  "Humminbird Track"
  !insertmacro RegisterType kmz "Google Earth KMZ"
  !insertmacro RefreshShell
SectionEnd

Section "Open .gpx files with ${APP}" SecAssoc
  WriteRegStr HKCU "Software\Classes\.gpx" "" "${PROGID}"
  !insertmacro RefreshShell
SectionEnd

Section "Open .adm, .usr, .hwr, .ht and .kmz files with ${APP}" SecAssocOther
  !insertmacro SetDefault adm
  !insertmacro SetDefault usr
  !insertmacro SetDefault hwr
  !insertmacro SetDefault ht
  !insertmacro SetDefault kmz
  !insertmacro RefreshShell
SectionEnd

Section "Desktop shortcut" SecDesktop
  CreateShortcut "$DESKTOP\${APP}.lnk" "$INSTDIR\${EXE}"
SectionEnd

!insertmacro MUI_FUNCTION_DESCRIPTION_BEGIN
  !insertmacro MUI_DESCRIPTION_TEXT ${SecMain} "The program files, a Start menu shortcut and an uninstaller."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecAssoc} "Double-clicking a .gpx file opens it in ${APP}."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecAssocOther} "Double-clicking a Garmin .adm, Lowrance .usr, Humminbird .hwr / .ht or Google Earth .kmz file opens it in ${APP}. (.kml files are left as they are.)"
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
  !insertmacro UnregisterType adm
  !insertmacro UnregisterType usr
  !insertmacro UnregisterType hwr
  !insertmacro UnregisterType ht
  !insertmacro UnregisterType kmz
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
