' Starts the launcher (and the apps) without a console window.
' "start.vbs /silent" (used at Windows startup) does not open the browser.
Set sh = CreateObject("WScript.Shell")
dir = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = dir
If WScript.Arguments.Count > 0 Then
  If LCase(WScript.Arguments(0)) = "/silent" Then sh.Environment("Process")("NO_BROWSER") = "1"
End If
sh.Run "node """ & dir & "\server.mjs""", 0, False
