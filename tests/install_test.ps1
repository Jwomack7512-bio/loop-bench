# Installs the built Setup.exe into a temporary folder, runs it, reinstalls and uninstalls it.
# Nothing outside that folder is touched.   powershell -ExecutionPolicy Bypass -File tests\install_test.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot
$setup = Get-ChildItem (Join-Path $root 'dist\LoopBench-*-Setup.exe') | Sort-Object LastWriteTime | Select-Object -Last 1
$t = Join-Path $env:TEMP ('lb-install-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
$inst = Join-Path $t "in st'all"; $links = Join-Path $t 'links'; $un = Join-Path $t 'unpacked'
$script:bad = 0
function Check($ok, $what) { if ($ok) { "   ok    $what" } else { "   FAIL  $what"; $script:bad++ } }
function Run($file, [string[]]$more) { $out = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $file @more; [pscustomobject]@{ code = $LASTEXITCODE; text = ($out -join ' ') } }
$videos = Join-Path ([Environment]::GetFolderPath('MyVideos')) 'Loop Bench'; $hadVideos = Test-Path $videos
$reg = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\LoopBench'; $hadReg = Test-Path $reg
$proc = $null
try {
  New-Item -ItemType Directory -Force $un | Out-Null
  Start-Process $setup.FullName -ArgumentList "/Q /C /T:$un" -Wait
  Check ((Test-Path "$un\payload.zip") -and (Test-Path "$un\setup.cmd")) "$($setup.Name) unpacks"
  $opts = '-InstallDir', $inst, '-ShortcutDir', $links, '-NoRegister', '-Quiet'
  $r = Run "$un\install.ps1" $opts
  Check ($r.code -eq 0) "installs: $($r.text)"
  $missing = Get-ChildItem "$root\app" -Recurse -File | Where-Object { $o = Join-Path $inst ('app' + $_.FullName.Substring("$root\app".Length)); -not (Test-Path -LiteralPath $o) -or (Get-FileHash -LiteralPath $o).Hash -ne (Get-FileHash $_.FullName).Hash }
  Check (-not $missing) "every app file is there and up to date $($missing.Name -join ', ')"
  foreach ($module in 'vlc_player.py', 'vlc_bridge.py') {
    Check ((Get-FileHash -LiteralPath "$inst\$module").Hash -eq (Get-FileHash -LiteralPath "$root\$module").Hash) "includes $module"
  }
  $lnk = (New-Object -ComObject WScript.Shell).CreateShortcut("$links\Loop Bench.lnk")
  Check ($lnk.TargetPath -eq (Join-Path $inst 'python\pythonw.exe') -and (Test-Path -LiteralPath $lnk.IconLocation.Split(',')[0])) 'the shortcut starts it with its own Python'

  $port = 47871
  $proc = Start-Process -FilePath $lnk.TargetPath -ArgumentList "$($lnk.Arguments) --no-window --port $port" -PassThru
  $page = $null; for ($i = 0; $i -lt 60 -and -not $page; $i++) { try { $page = (Invoke-WebRequest "http://127.0.0.1:$port/" -UseBasicParsing).Content } catch { Start-Sleep -Milliseconds 200 } }
  Check ($page -match 'name="loop-bench-helper" content="([^"]{16,})"') 'it starts and serves the app'
  $s = Invoke-RestMethod "http://127.0.0.1:$port/api/status" -Headers @{ 'X-LB-Token' = $Matches[1] }
  Check ($setup.Name -like "LoopBench-$($s.version)-*") "the version is $($s.version) everywhere"
  Check ($s.vlc -eq $true) 'installed app detects VLC'
  Check ($s.converter -eq $true -and $s.js_runtime -eq 'deno' -and $s.ytdlp.version) 'media tools are ready on first launch'
  Check ($s.ytdlp.path -eq "$inst\tools\yt-dlp.exe" -and -not $s.needs.js -and -not $s.needs.ytdlp) 'no YouTube setup downloads'
  foreach ($file in 'ffmpeg.exe','ffprobe.exe','yt-dlp.exe','deno.exe','NOTICE.txt','licenses\GPL-3.0.txt','licenses\deno-LICENSE.md','licenses\yt-dlp-LICENSE.txt') {
    Check (Test-Path -LiteralPath "$inst\tools\$file" -PathType Leaf) "installed tools\$file"
  }
  & "$inst\python\python.exe" -B "$root\tests\bundled_tools_test.py" $inst
  Check ($LASTEXITCODE -eq 0) 'conversion, export and local downloading work without other software on PATH'

  foreach ($rel in 'libvlc.dll', 'libvlccore.dll', 'plugins\demux\libavi_plugin.dll', 'plugins\demux\libmkv_plugin.dll', 'NOTICE.txt', 'COPYING.LIB.txt') {
    Check (Test-Path -LiteralPath "$inst\libvlc\$rel") "includes libvlc\$rel"
  }
  # Check the real engine using only the installed DLLs, independently of system VLC.
  $probe = @'
import os, sys
from pathlib import Path
root = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(root))
for key in ('ProgramW6432', 'ProgramFiles', 'ProgramFiles(x86)'):
    os.environ.pop(key, None)
import vlc_player
assert Path(vlc_player.find_vlc()) == root / 'libvlc'
engine = vlc_player.engine()
assert Path(engine.lib._name).resolve() == root / 'libvlc' / 'libvlc.dll'
assert engine.lib.libvlc_get_version().startswith(b'3.0.24 ')
'@
  $probe | & "$inst\python\python.exe" -B - $inst
  Check ($LASTEXITCODE -eq 0) 'loads private LibVLC without system VLC'
  'old plugin' | Set-Content -LiteralPath "$inst\libvlc\plugins\obsolete.txt"
  Check ($s.output_dir -eq $videos) "videos would go to $($s.output_dir)"

  New-Item -ItemType Directory -Force "$inst\tools" | Out-Null; 'x' | Set-Content -LiteralPath "$inst\tools\keep.txt"; '{}' | Set-Content -LiteralPath "$inst\config.json"
  $r = Run "$un\install.ps1" $opts
  Check ($r.code -eq 0 -and $proc.WaitForExit(3000)) 'installing over a running copy closes it first'
  Check (-not (Test-Path -LiteralPath "$inst\libvlc\plugins\obsolete.txt")) 'reinstall removes stale VLC plugins'
  Check ((Test-Path -LiteralPath "$inst\tools\keep.txt") -and (Test-Path -LiteralPath "$inst\config.json")) 'reinstalling keeps the downloaded tools and settings'

  Check ((Test-Path -LiteralPath "$inst\tools\licenses\GPL-3.0.txt") -and (Test-Path -LiteralPath "$inst\tools\deno.exe")) 'reinstall keeps media tools and notices together'
  $r = Run "$inst\uninstall.ps1" @('-Quiet')
  Check ($r.code -eq 0 -and -not (Test-Path -LiteralPath $inst) -and -not (Test-Path "$links\Loop Bench.lnk")) "uninstalls completely: $($r.text)"
  Check ((Test-Path $reg) -eq $hadReg -and (Test-Path $videos) -eq $hadVideos) 'nothing else on the PC was changed'
} catch { Check $false $_.Exception.Message
} finally {
  if ($proc -and -not $proc.HasExited) { $proc.Kill() }
  Remove-Item -LiteralPath $t -Recurse -Force -ErrorAction SilentlyContinue
}
if ($script:bad) { "`n$($script:bad) FAILED"; exit 1 } else { "`nALL PASSED" }
