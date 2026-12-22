<#
  Removes Loop Bench: its program folder, shortcuts and Settings > Apps entry.
  Your videos and saved loops (Videos\Loop Bench by default) are not touched.
#>
param([switch]$Quiet)

$ErrorActionPreference = 'Stop'
$AppName = 'Loop Bench'
$RegKey  = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\LoopBench'
$dir = $PSScriptRoot
Add-Type -AssemblyName System.Windows.Forms

function Show-Box([string]$Text, [string]$Buttons = 'OK', [string]$Icon = 'Information') {
  if ($Quiet) { Write-Host $Text; return 'Yes' }
  return [string][System.Windows.Forms.MessageBox]::Show($Text, "Uninstall $AppName", $Buttons, $Icon)
}

try {
  if ((Show-Box "Remove $AppName from this computer?`n`nYour videos and the clips you saved are kept." 'YesNo' 'Question') -ne 'Yes') { exit 0 }
  Set-Location $env:TEMP

  $info = $null
  $infoPath = Join-Path $dir 'install.json'
  if (Test-Path $infoPath) { $info = Get-Content $infoPath -Raw | ConvertFrom-Json }

  # stop a running helper from this folder so its files can be removed
  Get-CimInstance Win32_Process -Filter "Name='pythonw.exe' OR Name='python.exe'" |
    Where-Object { $_.CommandLine -and $_.CommandLine -like "*$dir*" } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

  $links = @()
  if ($info -and $info.shortcuts) { $links += $info.shortcuts }
  $links += (Join-Path ([Environment]::GetFolderPath('Programs')) "$AppName.lnk")
  $links += (Join-Path ([Environment]::GetFolderPath('Desktop')) "$AppName.lnk")
  $shell = New-Object -ComObject WScript.Shell
  foreach ($l in ($links | Select-Object -Unique)) {
    if (Test-Path $l) {
      # only remove shortcuts that point into this install
      $lnk = $shell.CreateShortcut($l)
      if (("$($lnk.TargetPath) $($lnk.Arguments) $($lnk.IconLocation)") -like "*$dir*") { Remove-Item $l -Force }
    }
  }

  if (-not $info -or $info.registered) {
    if (Test-Path $RegKey) { Remove-Item $RegKey -Recurse -Force }
  }

  Remove-Item $dir -Recurse -Force
  Show-Box "$AppName was removed." | Out-Null
  exit 0
} catch {
  Show-Box "Couldn't finish removing ${AppName}:`n`n$($_.Exception.Message)" 'OK' 'Error' | Out-Null
  exit 1
}
