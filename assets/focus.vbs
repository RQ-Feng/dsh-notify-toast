' Foreground helper for in-page toast clicks.
'
' An HTML5 Notification click fires inside the page, which can neither raise the
' OS window nor launch the dshnotify: protocol (the toast is not ours). So the
' page asks the Host for this helper instead: it just brings the DSH window to
' the front. The session switch is done by the page.
' Kept ASCII-only on purpose: Windows script hosts use the ANSI code page here.
Dim shell, wmi, procs, proc, activated
activated = False
On Error Resume Next
Set shell = CreateObject("WScript.Shell")
Set wmi = GetObject("winmgmts:\\.\root\cimv2")
Set procs = wmi.ExecQuery("SELECT ProcessId FROM Win32_Process WHERE Name = 'DeepSeek Harness.exe'")
For Each proc In procs
  If shell.AppActivate(CLng(proc.ProcessId)) Then
    activated = True
    Exit For
  End If
Next
If Not activated Then shell.AppActivate "DeepSeek Harness"
