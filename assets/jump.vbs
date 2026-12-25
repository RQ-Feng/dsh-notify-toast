' Toast action handler: parks the session id where the DSH page polls it and
' brings the DSH window back to the foreground.
' Invoked by Windows as: wscript.exe jump.vbs "dshnotify:open?id=<session-id>"
' Kept ASCII-only on purpose: Windows script hosts use the ANSI code page here.
Dim fso, uri, pos, id, amp, target, out, shell, wmi, procs, proc, activated
Set fso = CreateObject("Scripting.FileSystemObject")
If WScript.Arguments.Count = 0 Then WScript.Quit
uri = WScript.Arguments(0)
pos = InStr(1, uri, "id=", 1)
If pos = 0 Then WScript.Quit
id = Mid(uri, pos + 3)
amp = InStr(1, id, "&", 1)
If amp > 0 Then id = Left(id, amp - 1)
If id = "" Then WScript.Quit
target = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName)) & "\jump.json"
Set out = fso.OpenTextFile(target, 2, True)
out.Write "{""id"":""" & Replace(id, """", "") & """}"
out.Close

' A toast is usually clicked while the app is behind other windows (or
' minimized). Nothing in the page can raise the OS window, so do it here:
' AppActivate on the Electron PID restores and foregrounds the main window.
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
If Not activated Then
  ' Fall back to the window title when the process name differs (dev builds).
  shell.AppActivate "DeepSeek Harness"
End If
