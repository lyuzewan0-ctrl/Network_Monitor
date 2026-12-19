Option Explicit
Dim shell, command, watching, files, root, powershell
Set shell = CreateObject("WScript.Shell")
Set files = CreateObject("Scripting.FileSystemObject")
root = files.GetParentFolderName(WScript.ScriptFullName)
powershell = shell.ExpandEnvironmentStrings("%WINDIR%") & "\System32\WindowsPowerShell\v1.0\powershell.exe"
command = """" & powershell & """ -NoProfile -NonInteractive -ExecutionPolicy Bypass -File """ & root & "\background-launch.ps1"""
watching = False
If WScript.Arguments.Count > 0 Then
  If WScript.Arguments(0) = "--watch" Then
    command = command & " -Watch"
    watching = True
  End If
End If
WScript.Quit shell.Run(command, 0, watching)
