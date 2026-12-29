<#
  Loop Bench installer — for one Windows user, no admin rights needed.

  Copies Loop Bench to %LOCALAPPDATA%\Programs\Loop Bench, adds Start menu and
  desktop shortcuts, and registers an uninstaller under Settings > Apps.

  The package from build.py carries its own copy of Python, so nothing else has to be
  installed on the PC. (Installing from a source checkout without that copy uses the
  PC's own Python 3.8+.) The packages also include private media tools.
  Updates preserve settings and newer versions of the YouTube downloader.

  Test switches: -InstallDir, -ShortcutDir (put shortcuts there), -NoRegister, -Quiet
#>
param(
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA 'Programs\Loop Bench'),
  [string]$ShortcutDir = '',
  [switch]$NoDesktopShortcut,
  [switch]$NoRegister,
  [switch]$Quiet
)

$ErrorActionPreference = 'Stop'
$AppName = 'Loop Bench'
$Version = '1.3'
$RegKey  = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\LoopBench'
Add-Type -AssemblyName System.Windows.Forms

function Show-Box([string]$Text, [string]$Buttons = 'OK', [string]$Icon = 'Information') {
  if ($Quiet) { Write-Host $Text; return 'OK' }
  return [string][System.Windows.Forms.MessageBox]::Show($Text, "$AppName Setup", $Buttons, $Icon)
}

try {
  # ------------------------------------------------------------ find the files
  $here = $PSScriptRoot
  $source = $null
  $temp = $null
  if (Test-Path (Join-Path $here 'payload.zip')) {
    # running from Setup.exe: the program files come zipped next to this script
    $temp = Join-Path $env:TEMP ('LoopBench-setup-' + [guid]::NewGuid().ToString('N'))
    Expand-Archive -Path (Join-Path $here 'payload.zip') -DestinationPath $temp -Force
    $source = $temp
  } elseif (Test-Path (Join-Path $here 'app\index.html')) {
    $source = $here                                   # extracted zip
  } elseif (Test-Path (Join-Path $here '..\app\index.html')) {
    $source = (Resolve-Path (Join-Path $here '..')).Path   # source checkout (installer\install.ps1)
  }
  if (-not $source) {
    Show-Box "Setup can't find Loop Bench's files next to it.`n`nIf you opened the .zip, extract it first (right-click > Extract All), then run 'Install Loop Bench' from the extracted folder." 'OK' 'Error' | Out-Null
    exit 1
  }
  $extras = if (Test-Path (Join-Path $source 'uninstall.ps1')) { $source } else { $here }

  # Check the packaged runtime before making any changes to an existing installation.
  $vlcSource = Join-Path $source 'libvlc'
  $toolSource = Join-Path $source 'tools'
  $mediaFiles = 'ffmpeg.exe', 'ffprobe.exe', 'yt-dlp.exe', 'deno.exe', 'NOTICE.txt'
  $hasBundle = Test-Path -LiteralPath (Join-Path $toolSource 'NOTICE.txt')
  if (Test-Path -LiteralPath (Join-Path $source 'python\pythonw.exe')) {
    foreach ($rel in ($mediaFiles + @('licenses\GPL-3.0.txt', 'licenses\deno-LICENSE.md', 'licenses\yt-dlp-LICENSE.txt'))) {
      if (-not (Test-Path -LiteralPath (Join-Path $toolSource $rel) -PathType Leaf)) {
        throw "The media tools are incomplete. Download the full Loop Bench installer again."
      }
    }
    foreach ($rel in 'libvlc.dll', 'libvlccore.dll', 'plugins\codec\libavcodec_plugin.dll', 'plugins\demux\libmkv_plugin.dll', 'NOTICE.txt', 'COPYING.LIB.txt') {
      if (-not (Test-Path -LiteralPath (Join-Path $vlcSource $rel) -PathType Leaf)) {
        throw "The LibVLC runtime is incomplete. Download the full Loop Bench installer again."
      }
    }
  }

  # ---------------------------------------------- close a running Loop Bench
  if (Test-Path $InstallDir) {
    Get-CimInstance Win32_Process -Filter "Name='pythonw.exe' OR Name='python.exe'" |
      Where-Object { $_.CommandLine -and $_.CommandLine -like "*$InstallDir*" } |
      ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Milliseconds 300
  }

  # ------------------------------------------------------------- copy program
  New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
  $appDir = Join-Path $InstallDir 'app'
  if (Test-Path $appDir) { Remove-Item $appDir -Recurse -Force }
  Copy-Item (Join-Path $source 'app') $appDir -Recurse
  $pyDir = Join-Path $InstallDir 'python'
  if (Test-Path (Join-Path $source 'python\pythonw.exe')) {
    if (Test-Path $pyDir) { Remove-Item $pyDir -Recurse -Force }
    Copy-Item (Join-Path $source 'python') $pyDir -Recurse
  }
  if (Test-Path -LiteralPath (Join-Path $vlcSource 'libvlc.dll')) {
    $vlcDir = Join-Path $InstallDir 'libvlc'
    if (Test-Path -LiteralPath $vlcDir) { Remove-Item -LiteralPath $vlcDir -Recurse -Force }
    Copy-Item -LiteralPath $vlcSource -Destination $vlcDir -Recurse
  }
  if ($hasBundle) {
    $tools = Join-Path $InstallDir 'tools'
    New-Item -ItemType Directory -Force -Path $tools | Out-Null
    foreach ($file in $mediaFiles) {
      $src = Join-Path $toolSource $file
      $dst = Join-Path $tools $file
      if ($file -eq 'yt-dlp.exe' -and (Test-Path -LiteralPath $dst -PathType Leaf)) {
        # Do not undo a newer update installed from the app menu.
        $old = (Get-Item -LiteralPath $dst).VersionInfo.FileVersion -as [version]
        $new = (Get-Item -LiteralPath $src).VersionInfo.FileVersion -as [version]
        if ($old -and $new -and $old -gt $new) { continue }
      }
      Copy-Item -LiteralPath $src -Destination $dst -Force
    }
    Copy-Item -LiteralPath (Join-Path $toolSource 'licenses') -Destination $tools -Recurse -Force
  }
  foreach ($f in 'loop_bench.py', 'vlc_player.py', 'vlc_bridge.py', 'Loop Bench.pyw', 'README.md') {
    Copy-Item (Join-Path $source $f) $InstallDir -Force
  }
  foreach ($f in 'uninstall.ps1', 'loop-bench.ico') {
    Copy-Item (Join-Path $extras $f) $InstallDir -Force
  }
  # files from a downloaded zip/exe carry a "came from the internet" mark; clear it
  Get-ChildItem $InstallDir -Recurse -File | Unblock-File

  # ------------------------------------------------------ what can launch it
  function Find-Pythonw {
    $found = @()
    $py = Get-Command 'py.exe' -ErrorAction SilentlyContinue
    if ($py) { $found += ,@($py.Source, '-3') }
    foreach ($n in 'python.exe', 'python3.exe') {
      foreach ($c in @(Get-Command $n -All -ErrorAction SilentlyContinue)) { $found += ,@($c.Source) }
    }
    foreach ($cmd in $found) {
      try {
        $exe = $cmd[0]
        $pre = @($cmd | Select-Object -Skip 1)
        $out = & $exe @pre -c 'import sys; print(sys.executable if sys.version_info >= (3, 8) else '''')' 2>$null
        if ($LASTEXITCODE -eq 0 -and $out) {
          $w = Join-Path (Split-Path ([string]$out).Trim()) 'pythonw.exe'
          if (Test-Path $w) { return $w }
        }
      } catch { }
    }
    return $null
  }

  $bundled = Join-Path $InstallDir 'python\pythonw.exe'
  $pythonw = if (Test-Path $bundled) { $bundled } else { Find-Pythonw }
  if (-not $pythonw) { throw "This copy of Setup doesn't include Python, and none was found on this PC. Use LoopBench-Setup.exe from the download page instead." }
  $target = $pythonw
  $arguments = '"' + (Join-Path $InstallDir 'loop_bench.py') + '"'

  # ---------------------------------------------------------------- shortcuts
  $icon = Join-Path $InstallDir 'loop-bench.ico'
  $shell = New-Object -ComObject WScript.Shell
  function New-Link([string]$Path) {
    $lnk = $shell.CreateShortcut($Path)
    $lnk.TargetPath = $target
    $lnk.Arguments = $arguments
    $lnk.WorkingDirectory = $InstallDir
    $lnk.IconLocation = "$icon,0"
    $lnk.Description = 'Loop, slow down and step through training videos'
    $lnk.Save()
    return $Path
  }
  $links = @()
  if ($ShortcutDir) {
    New-Item -ItemType Directory -Force -Path $ShortcutDir | Out-Null
    $links += New-Link (Join-Path $ShortcutDir "$AppName.lnk")
  } else {
    $links += New-Link (Join-Path ([Environment]::GetFolderPath('Programs')) "$AppName.lnk")
    if (-not $NoDesktopShortcut) {
      $links += New-Link (Join-Path ([Environment]::GetFolderPath('Desktop')) "$AppName.lnk")
    }
  }

  # ------------------------------------------------------- remember + register
  @{ version = $Version; shortcuts = $links; installedAt = (Get-Date).ToString('s'); registered = (-not $NoRegister) } |
    ConvertTo-Json | Set-Content -Path (Join-Path $InstallDir 'install.json') -Encoding UTF8

  if (-not $NoRegister) {
    $size = [int]((Get-ChildItem $InstallDir -Recurse -File | Measure-Object Length -Sum).Sum / 1KB)
    $uninst = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + (Join-Path $InstallDir 'uninstall.ps1') + '"'
    New-Item -Path $RegKey -Force | Out-Null
    $values = @{
      DisplayName = $AppName; DisplayVersion = $Version; Publisher = 'Loop Bench'
      InstallLocation = $InstallDir; DisplayIcon = $icon
      UninstallString = $uninst; QuietUninstallString = "$uninst -Quiet"
      InstallDate = (Get-Date).ToString('yyyyMMdd')
    }
    foreach ($k in $values.Keys) { Set-ItemProperty -Path $RegKey -Name $k -Value $values[$k] }
    New-ItemProperty -Path $RegKey -Name 'NoModify' -Value 1 -PropertyType DWord -Force | Out-Null
    New-ItemProperty -Path $RegKey -Name 'NoRepair' -Value 1 -PropertyType DWord -Force | Out-Null
    New-ItemProperty -Path $RegKey -Name 'EstimatedSize' -Value $size -PropertyType DWord -Force | Out-Null
  }

  if ($temp) { Remove-Item $temp -Recurse -Force -ErrorAction SilentlyContinue }

  # ------------------------------------------------------------------- done
  $how = "Choose Open video to play a local file. Mark the beginning and end of the part you want to repeat."
  if (Test-Path -LiteralPath (Join-Path $InstallDir 'libvlc\libvlc.dll')) {
    $how += " The included VLC engine plays MKV and AVI files directly."
  }
  if ($hasBundle) {
    $how += " Conversion, clip export and YouTube tools are included."
  }
  $answer = Show-Box "$AppName is installed.`n`n$how`n`nYou'll find it in the Start menu$(if (-not $NoDesktopShortcut -and -not $ShortcutDir) { ' and on your desktop' }). Open it now?" 'YesNo'
  if ($answer -eq 'Yes') { Start-Process -FilePath $links[0] }
  exit 0
} catch {
  Show-Box "$AppName couldn't be installed:`n`n$($_.Exception.Message)" 'OK' 'Error' | Out-Null
  exit 1
}
