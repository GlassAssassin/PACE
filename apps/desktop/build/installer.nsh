; Added to the installer that electron-builder makes (Phase 6, Part 6a).
;
; The uninstaller removes the program and nothing else. Everything a learner has done is in the data
; folder, %USERPROFILE%\.pace, which is not under the program's folder and is never deleted here.
; The uninstaller says so, once, as it starts removing. "/SD IDOK" answers the box when it runs silently.

!macro customUnInstall
  ; Not when a newer version is replacing this one: then nothing is being removed.
  ${ifNot} ${isUpdated}
    MessageBox MB_OK|MB_ICONINFORMATION "This removes the PACE program only.$\r$\n$\r$\nYour learning data is not touched. It stays in:$\r$\n$PROFILE\.pace$\r$\n$\r$\nKeep that folder if you may install PACE again. Delete it yourself if you want everything gone." /SD IDOK
  ${endIf}
!macroend
