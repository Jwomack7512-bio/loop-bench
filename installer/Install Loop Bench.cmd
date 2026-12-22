@echo off
rem Installs Loop Bench for this Windows user. Run it from the extracted zip folder.
if not exist "%~dp0app\index.html" (
  echo.
  echo  Please extract the whole zip first: right-click it, choose "Extract All",
  echo  then run "Install Loop Bench" from the extracted folder.
  echo.
  pause
  exit /b 1
)
start "" powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0install.ps1"
