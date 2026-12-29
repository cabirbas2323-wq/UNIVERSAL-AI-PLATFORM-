@echo off
setlocal
cd /d "%~dp0"
if errorlevel 1 exit /b 1
where node >nul 2>&1
if errorlevel 1 (
  echo Node.js 22.13+ gerekli. docs\LOCAL_SETUP_GUIDE_TR.md dosyasina bakin.
  exit /b 1
)
node scripts\local-setup-guide.mjs
exit /b %ERRORLEVEL%
