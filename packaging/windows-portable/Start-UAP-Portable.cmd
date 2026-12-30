@echo off
setlocal
set "PATH=%~dp0runtime;%PATH%"
cd /d "%~dp0app"
if errorlevel 1 (
  echo UAP uygulama klasoru acilamadi.
  pause
  exit /b 1
)
"%~dp0runtime\node.exe" scripts\local-setup-guide.mjs
set "result=%ERRORLEVEL%"
if not "%result%"=="0" (
  echo Yerel kurulum veya baslatma basarisiz. app\docs\LOCAL_SETUP_GUIDE_TR.md dosyasina bakin.
  pause
)
exit /b %result%
