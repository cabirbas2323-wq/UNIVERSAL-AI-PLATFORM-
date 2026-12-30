@echo off
setlocal
cd /d "%~dp0"
if errorlevel 1 (
  echo Kaynak veya onizleme klasoru acilamadi.
  pause
  exit /b 1
)
where node >nul 2>&1
if errorlevel 1 (
  echo Node.js 22.13 veya yeni surumunu kurun; docs\QUICKSTART_LOCAL_TR.md dosyasina bakin.
  pause
  exit /b 1
)
rem Explicit opt-in browser handoff; no browser opens by the default wrapper.
node scripts\launch-local.mjs --temporary-owner --open-browser
set "result=%ERRORLEVEL%"
if not "%result%"=="0" (
  echo Yerel on kontrol veya runtime basarisiz. docs\QUICKSTART_LOCAL_TR.md dosyasina bakin.
  pause
)
exit /b %result%
