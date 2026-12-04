' Lanzador portable en 1 clic para Zelia <-> Hermes (sin ventana negra de consola).
' Si Zelia ya está corriendo, solo abre la ventana; si no, la arranca en segundo plano.
Option Explicit

Dim fso, shell, baseDir, envPath, nodeModulesPath
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

baseDir = fso.GetParentFolderName(WScript.ScriptFullName)
envPath = fso.BuildPath(baseDir, ".env")
nodeModulesPath = fso.BuildPath(baseDir, "node_modules")

If Not fso.FileExists(envPath) Then
  MsgBox "Falta el archivo .env en:" & vbCrLf & baseDir & vbCrLf & vbCrLf & _
         "Copia .env.example a .env y pega tu GEMINI_API_KEY.", vbExclamation, "Zelia"
  WScript.Quit 1
End If

shell.CurrentDirectory = baseDir

' Si es la primera vez en una PC nueva, instala dependencias automáticamente.
If Not fso.FolderExists(nodeModulesPath) Then
  shell.Run "cmd /c npm install --omit=dev", 0, True
End If

' Arranca server.mjs oculto (0 = ventana oculta, False = no bloquear).
shell.Run "node """ & fso.BuildPath(baseDir, "server.mjs") & """", 0, False
