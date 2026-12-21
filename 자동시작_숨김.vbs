' 일잘랩 공문우체국을 콘솔 창 없이 백그라운드로 자동 시작합니다.
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = dir
shell.Run "node server.mjs", 0, False
