@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Install Node.js 24 or later and try again.
  pause
  exit /b 1
)
node -e "if(Number(process.versions.node.split('.')[0]) < 24) process.exit(1)"
if errorlevel 1 (
  echo Node.js 24 or later is required.
  pause
  exit /b 1
)
start "" /b powershell -NoProfile -WindowStyle Hidden -Command "$port=$env:PHARMACY_WEB_PORT; if (!$port) {$port=3210}; $url='http://127.0.0.1:'+ $port; for ($i=0;$i -lt 30;$i++) {try {$response=Invoke-WebRequest -UseBasicParsing -Uri $url -TimeoutSec 1; if ($response.StatusCode -eq 200) {Start-Process $url; break}} catch {Start-Sleep -Milliseconds 350}}"
node start-platform.mjs
if errorlevel 1 pause
