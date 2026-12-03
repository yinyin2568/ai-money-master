!macro customInit
  ; Preserve an explicit /D path or an existing installation during upgrades.
  !insertmacro GetDParameter $R0
  ${If} $R0 == ""
  ${AndIf} $perMachineInstallationFolder == ""
  ${AndIf} ${FileExists} "D:\."
    StrCpy $INSTDIR "D:\Program Files\${APP_FILENAME}"
  ${EndIf}
!macroend
