@echo off
cd /d "%~dp0\.."
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 20+ wurde nicht gefunden. Bitte von https://nodejs.org installieren.
  pause
  exit /b 1
)
if not exist node_modules (
  echo Installiere Abhaengigkeiten...
  call npm install
  if errorlevel 1 (
    pause
    exit /b 1
  )
)
echo Starte Macropad Studio auf http://localhost:3010 ...
start "" http://localhost:3010
call npm run macropad-app
pause
