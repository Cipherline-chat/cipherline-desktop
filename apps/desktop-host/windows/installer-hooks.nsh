; NSIS hooks for the Windows installer (tauri.conf.json bundle.windows.nsis.installerHooks).
;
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
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Only remove it while it still points at THIS install, so an Electron that took it over keeps its link.
  ReadRegStr $R0 HKCU "Software\Classes\cipherline\shell\open\command" ""
  StrCmp $R0 '"$INSTDIR\cipherline-next.exe" "%1"' 0 +2
  DeleteRegKey HKCU "Software\Classes\cipherline"
!macroend
