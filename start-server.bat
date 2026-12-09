@echo off
setlocal
cd /d "%~dp0"
set "PORT=8080"
set "URL=http://127.0.0.1:%PORT%/index.html"
title Dojang Game Server

where py >nul 2>nul
if not errorlevel 1 (
  start "Dojang Game Server" /min py -3 -m http.server %PORT% --bind 127.0.0.1
  goto open
)

where python >nul 2>nul
if not errorlevel 1 (
  start "Dojang Game Server" /min python -m http.server %PORT% --bind 127.0.0.1
  goto open
)

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0server.ps1"
goto end

:open
timeout /t 2 /nobreak >nul
start "" "%URL%"

:end
endlocal
