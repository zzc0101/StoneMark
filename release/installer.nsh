!macro customCheckAppRunning
  StrCpy $R2 ""
  ${If} ${FileExists} "$INSTDIR\StoneMark.exe"
    StrCpy $R2 "$INSTDIR\StoneMark.exe"
  ${ElseIf} ${FileExists} "$INSTDIR\StoneMark.exe"
    StrCpy $R2 "$INSTDIR\StoneMark.exe"
  ${EndIf}
  ${If} $R2 != ""
    InitPluginsDir
    File /oname=$PLUGINSDIR\stonemark-upgrade-check.cjs "${BUILD_RESOURCES_DIR}\prepare-upgrade.cjs"
    ReadEnvStr $R1 "ELECTRON_RUN_AS_NODE"
    System::Call 'kernel32::SetEnvironmentVariable(t "ELECTRON_RUN_AS_NODE", t "1")'
    nsExec::ExecToLog /TIMEOUT=120000 '"$R2" "$PLUGINSDIR\stonemark-upgrade-check.cjs" "$INSTDIR"'
    Pop $R0
    ${If} $R1 == ""
      System::Call 'kernel32::SetEnvironmentVariable(t "ELECTRON_RUN_AS_NODE", p 0)'
    ${Else}
      System::Call 'kernel32::SetEnvironmentVariable(t "ELECTRON_RUN_AS_NODE", t "$R1")'
    ${EndIf}
    ${If} $R0 != 0
      SetErrorLevel 2
      IfSilent silentFailure
      MessageBox MB_OK|MB_ICONEXCLAMATION "无法确认石标工作区服务已安全退出，安装已停止。请查看安装日志中的原因；活动任务结束后可重试。"
      Quit
      silentFailure:
      DetailPrint "安全检查失败；安装器不会结束无法确认归属的进程。请稍后重试。"
      Quit
    ${EndIf}
  ${EndIf}
  StrCpy $R0 1
!macroend
