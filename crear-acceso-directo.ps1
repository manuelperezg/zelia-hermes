# Crea un acceso directo "Zelia" en el Escritorio y Menú Inicio (anclable a la barra de tareas).
$ErrorActionPreference = "Stop"

$ProjectDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$VbsPath = Join-Path $ProjectDir "Zelia.vbs"
$WshShell = New-Object -ComObject WScript.Shell

$Targets = @(
  (Join-Path ([Environment]::GetFolderPath("Desktop")) "Zelia.lnk"),
  (Join-Path ([Environment]::GetFolderPath("Programs")) "Zelia.lnk")
)

foreach ($lnkPath in $Targets) {
  $shortcut = $WshShell.CreateShortcut($lnkPath)
  $shortcut.TargetPath = "$env:SystemRoot\System32\wscript.exe"
  $shortcut.Arguments = "`"$VbsPath`""
  $shortcut.WorkingDirectory = $ProjectDir
  $shortcut.Description = "Hablar con Zelia (Asistente personal)"
  $shortcut.IconLocation = "$env:SystemRoot\System32\imageres.dll,109"
  $shortcut.Save()
  Write-Host "Acceso directo creado: $lnkPath"
}

Write-Host "`nListo. Haz clic derecho en el acceso directo 'Zelia' -> 'Anclar a la barra de tareas' para abrirla con 1 solo clic."
