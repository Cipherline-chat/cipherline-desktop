; NSIS hooks for the Windows installer (tauri.conf.json bundle.windows.nsis.installerHooks).
;
; ONE-CLICK INSTALL (owner 2026-12-24): double-clicking the installer asks nothing. It shows a small
; Cipherline window with a progress bar, installs for this user (no admin prompt), then opens the app.
; It works by switching Tauri's own passive mode (/P) on once the window exists, so every wizard page
; skips itself; the template is not forked. Silent runs (/S, the in-app updater) never get here.
; Over an existing install it takes the updater's path (/UPDATE): files are replaced in place and the
; old uninstaller is not run. The splash pictures come from windows/splash/make.cjs.

Var ClSplash    ; 1 = the Cipherline window replaces the wizard
Var ClOneClick  ; 1 = started without flags: open the app when done

!define MUI_CUSTOMFUNCTION_GUIINIT ClGuiInit
!define CL_BG 0x0B0F1E
!define CL_SPLASH "${__FILEDIR__}\splash"

; Declared before every other section, so it runs first (ahead of the WebView2 download).
Section "-ClSplash"
  ${If} $ClSplash = 1
    Call ClShowSplash
  ${EndIf}
SectionEnd

; Borderless window the size of the picture, centred; wizard chrome hidden.
Function ClShowSplash
  InitPluginsDir
  ; Screen DPI picks the sharpest picture that fits.
  System::Call 'user32::GetDC(p 0) p .r0'
  System::Call 'gdi32::GetDeviceCaps(p r0, i 88) i .r1'
  System::Call 'user32::ReleaseDC(p 0, p r0)'
  ${If} $1 >= 192
    File "/oname=$PLUGINSDIR\splash.bmp" "${CL_SPLASH}\splash-200.bmp"
    StrCpy $2 840
    StrCpy $3 560
  ${ElseIf} $1 >= 144
    File "/oname=$PLUGINSDIR\splash.bmp" "${CL_SPLASH}\splash-150.bmp"
    StrCpy $2 630
    StrCpy $3 420
  ${ElseIf} $1 >= 120
    File "/oname=$PLUGINSDIR\splash.bmp" "${CL_SPLASH}\splash-125.bmp"
    StrCpy $2 525
    StrCpy $3 350
  ${Else}
    File "/oname=$PLUGINSDIR\splash.bmp" "${CL_SPLASH}\splash-100.bmp"
    StrCpy $2 420
    StrCpy $3 280
  ${EndIf}

  FindWindow $4 "#32770" "" $HWNDPARENT  ; the page inside the window

  ; WS_POPUP | WS_VISIBLE: no title bar, no border.
  System::Call 'user32::SetWindowLong(p $HWNDPARENT, i -16, i 0x90000000)'
  System::Call 'user32::GetSystemMetrics(i 0) i .r5'
  System::Call 'user32::GetSystemMetrics(i 1) i .r6'
  IntOp $5 $5 - $2
  IntOp $5 $5 / 2
  IntOp $6 $6 - $3
  IntOp $6 $6 / 2
  System::Call 'user32::SetWindowPos(p $HWNDPARENT, p 0, i r5, i r6, i r2, i r3, i 0x24)'
  ; Rounded corners, matching the border drawn in the picture (12px at 100 %).
  IntOp $7 $2 * 24
  IntOp $7 $7 / 420
  IntOp $8 $2 + 1
  IntOp $9 $3 + 1
  System::Call 'gdi32::CreateRoundRectRgn(i 0, i 0, i r8, i r9, i r7, i r7) p .r8'
  System::Call 'user32::SetWindowRgn(p $HWNDPARENT, p r8, i 1)'

  ; Header, buttons, lines and branding of the wizard.
  ${ForEach} $0 1 3 + 1
    GetDlgItem $5 $HWNDPARENT $0
    ShowWindow $5 0
  ${Next}
  ${ForEach} $0 1028 1046 + 1
    ${If} $0 <> 1044  ; 1044 is where the page sits
      GetDlgItem $5 $HWNDPARENT $0
      ShowWindow $5 0
    ${EndIf}
  ${Next}
  GetDlgItem $5 $HWNDPARENT 1256
  ShowWindow $5 0
  SetCtlColors $HWNDPARENT "" ${CL_BG}

  System::Call 'user32::SetWindowPos(p r4, p 0, i 0, i 0, i r2, i r3, i 0x20)'
  SetCtlColors $4 "" ${CL_BG}

  ; The wizard's file list and "details" button.
  GetDlgItem $5 $4 1016
  ShowWindow $5 0
  GetDlgItem $5 $4 1027
  ShowWindow $5 0

  ; Thin teal progress bar near the bottom: 60% wide, centred.
  GetDlgItem $5 $4 1004
  System::Call 'uxtheme::SetWindowTheme(p r5, w " ", w " ")'
  System::Call 'user32::SetWindowLong(p r5, i -16, i 0x50000001)'  ; child, visible, smooth, no border
  System::Call 'user32::SetWindowLong(p r5, i -20, i 0)'
  SendMessage $5 0x0409 0 0x00C8E025  ; PBM_SETBARCOLOR, BGR of #25E0C8
  SendMessage $5 0x2001 0 0x0042251C  ; PBM_SETBKCOLOR, BGR of #1C2542
  IntOp $6 $2 / 5
  IntOp $7 $2 - $6
  IntOp $7 $7 - $6
  IntOp $8 $3 * 244
  IntOp $8 $8 / 280
  IntOp $9 $3 / 56
  System::Call 'user32::SetWindowPos(p r5, p 0, i r6, i r8, i r7, i r9, i 0x20)'

  ; The picture, behind the bar. It goes in the status line's control rather than a new one: that control
  ; belongs to the window's own thread, so clicks reach the page and the window stays draggable.
  GetDlgItem $6 $4 1006
  System::Call 'user32::SetWindowLong(p r6, i -16, i 0x5400000E)'  ; child, visible, SS_BITMAP
  System::Call 'user32::LoadImage(p 0, t "$PLUGINSDIR\splash.bmp", i 0, i 0, i 0, i 0x10) p .r7'
  SendMessage $6 0x0172 0 $7  ; STM_SETIMAGE
  System::Call 'user32::SetWindowPos(p r6, p 0, i 0, i 0, i r2, i r3, i 0x24)'
  System::Call 'user32::SetWindowPos(p r6, p 1, i 0, i 0, i 0, i 0, i 0x13)'  ; bottom of the z-order
  ; Drag from anywhere. A disabled bar lets its clicks fall through to the page.
  GetDlgItem $5 $4 1004
  EnableWindow $5 0
  File "/oname=$PLUGINSDIR\cldrag.dll" "${__FILEDIR__}\drag\cldrag.dll"
  System::Call '$PLUGINSDIR\cldrag.dll::Drag(p r4)'
  System::Call 'user32::RedrawWindow(p $HWNDPARENT, p 0, p 0, i 0x185)'
FunctionEnd

; A failure would leave a window with no buttons: say so, then close.
Function .onInstFailed
  ${If} $ClSplash = 1
    MessageBox MB_ICONEXCLAMATION "Cipherline could not be installed. Close Cipherline and run this file again."
    Quit
  ${EndIf}
FunctionEnd

; Expanded after the template has declared its variables, so this is where GuiInit can set them.
!macro NSIS_HOOK_PREFINISHPAGE
  Function ClGuiInit
    StrCpy $ClSplash 1
    ${If} $PassiveMode <> 1
      StrCpy $ClOneClick 1
      StrCpy $PassiveMode 1
      ReadRegStr $R0 SHCTX "${UNINSTKEY}" "UninstallString"
      ${If} $R0 != ""
        StrCpy $UpdateMode 1
      ${EndIf}
    ${EndIf}
  FunctionEnd
!macroend

; The app used to ship as "Cipherline Next" (install folder, Start menu entry, shortcuts and the
; Apps & Features entry all carried that name). It is now plain "Cipherline", which Tauri turns
; into a NEW install folder and a NEW uninstall entry. Before the new copy goes in, remove the
; old "Cipherline Next" install of this user so Apps & Features and the Start menu show one app.
; Only names this installer itself used to create are touched; Electron's Cipherline
; (%LOCALAPPDATA%\Programs\desktop, its own uninstall key) is never named here. The user's data
; (%APPDATA%\Cipherline-Next, %LOCALAPPDATA%\chat.cipherline.next) is not touched.
!macro NSIS_HOOK_PREINSTALL
  ; Per-user install: HKCU and the user's own folders.
  Delete "$DESKTOP\Cipherline Next.lnk"
  Delete "$SMPROGRAMS\Cipherline Next.lnk"
  Delete "$SMPROGRAMS\Cipherline Next\Cipherline Next.lnk"
  RMDir "$SMPROGRAMS\Cipherline Next"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Cipherline Next"
  DeleteRegKey HKCU "Software\Cipherline LLC\Cipherline Next"
  RMDir /r "$LOCALAPPDATA\Cipherline Next"
!macroend

; Cipherline: own the cipherline:// scheme from install, not only from first launch.
; Same keys as src/deeplink_host.rs (what Electron's setAsDefaultProtocolClient writes), per user.
; Electron (electron/protocol-owner.ts) defers to an installed Cipherline (Rust), so it will not take them back.
; (Folded in from nsis-hooks.nsh: Tauri takes ONE hooks file. The binary is still cipherline-next.exe.)
!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr HKCU "Software\Classes\cipherline" "" "URL:cipherline"
  WriteRegStr HKCU "Software\Classes\cipherline" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\cipherline\shell\open\command" "" '"$INSTDIR\cipherline-next.exe" "%1"'
  ; A plain double-click has no /R: open the app ourselves.
  ${If} $ClOneClick = 1
    nsis_tauri_utils::RunAsUser "$INSTDIR\cipherline-next.exe" ""
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Only remove it while it still points at THIS install, so an Electron that took it over keeps its link.
  ReadRegStr $R0 HKCU "Software\Classes\cipherline\shell\open\command" ""
  StrCmp $R0 '"$INSTDIR\cipherline-next.exe" "%1"' 0 +2
  DeleteRegKey HKCU "Software\Classes\cipherline"
!macroend
