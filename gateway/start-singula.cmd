@echo off
setlocal
where.exe node.exe >nul 2>&1
if errorlevel 1 (
  >&2 echo Node.js 24 or newer is required: https://nodejs.org/
  exit /b 1
)
node.exe "%~dp0src\launch.js" %*
exit /b %errorlevel%
