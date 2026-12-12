!macro customInstall
  ; Register Notelia under HKCU for clean per-user file associations and Windows Explorer "New -> Markdown"
  WriteRegStr HKCU "Software\Classes\.md\ShellNew" "NullFile" ""
  WriteRegStr HKCU "Software\Classes\.md\ShellNew" "FileName" ""
  WriteRegStr HKCU "Software\Classes\Applications\Notelia.exe\shell\open\command" "" '"$INSTDIR\Notelia.exe" "%1"'
!macroend

!macro customUnInstall
  DeleteRegKey HKCU "Software\Classes\Applications\Notelia.exe"
!macroend
