@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Install Node.js 24 or later, then run this file again.
  pause
  exit /b 1
)
node server/start-with-ai.mjs --phone %1
if errorlevel 1 pause
