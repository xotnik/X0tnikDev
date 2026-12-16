@echo off
chcp 65001 >nul
title GameHost - Launcher
cd /d "%~dp0"

echo.
echo  ============================
echo       GAMEHOST LOCAL
echo  ============================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js is not installed. Install it from https://nodejs.org/
  pause
  exit /b 1
)

node -e "const [a,b]=process.versions.node.split('.').map(Number); process.exit((a===20&&b>=19)||(a>=22&&(a>22||b>=12))?0:1)" >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Install Node.js 20.19+ or 22.12+ from https://nodejs.org/
  pause
  exit /b 1
)

where npm >nul 2>nul
if errorlevel 1 (
  echo [ERROR] npm was not found. Reinstall Node.js.
  pause
  exit /b 1
)

where py >nul 2>nul
if not errorlevel 1 (
  set "PY=py -3"
) else (
  where python >nul 2>nul
  if errorlevel 1 (
    echo [ERROR] Python 3 is not installed. Install it from https://python.org/
    pause
    exit /b 1
  )
  set "PY=python"
)

if not exist "backend\.venv\Scripts\python.exe" (
  echo [1/4] Creating Python environment...
  %PY% -m venv backend\.venv
  if errorlevel 1 goto fail
)

echo [2/4] Installing Python packages...
"backend\.venv\Scripts\python.exe" -m pip install -r "backend\requirements.txt"
if errorlevel 1 goto fail

if not exist "frontend\node_modules" (
  echo [3/4] Installing frontend packages...
  pushd frontend
  call npm install
  if errorlevel 1 (
    popd
    goto fail
  )
  popd
) else (
  echo [3/4] Frontend packages already installed.
)

echo [4/4] Starting GameHost API and Web...
start "GameHost API + Web" cmd /k "cd /d ""%~dp0frontend"" && node start-dev.mjs"

echo.
echo GameHost is starting. Free API and Web ports will be selected automatically.
echo Keep the GameHost terminal window open. Close it to stop the app.
pause
exit /b 0

:fail
echo.
echo [ERROR] Startup failed. Read the error above.
pause
exit /b 1
