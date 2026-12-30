@echo off
setlocal
cd /d "%~dp0"
if errorlevel 1 (
  echo Kaynak klasoru acilamadi.
  pause
  exit /b 1
)
where node >nul 2>&1
if errorlevel 1 (
  echo Node.js 22.13 veya yenisi gerekli.
  echo Resmi indirme: https://nodejs.org/en/download
  echo Kurulumdan sonra yeni terminal acip bu dosyayi yeniden calistirin.
  pause
  exit /b 1
)
node scripts\local-setup-guide.mjs
set "result=%ERRORLEVEL%"
if not "%result%"=="0" (
  echo Yerel kurulum veya baslatma basarisiz. docs\LOCAL_SETUP_GUIDE_TR.md dosyasina bakin.
  pause
)
exit /b %result%
