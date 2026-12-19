@echo off
rem PiRaiders Courier: install or update for the signed-in user (no administrator). Double-click it.
setlocal
"%~dp0program\node\node.exe" "%~dp0program\app\packaging\install.js" %*
set "RESULT=%ERRORLEVEL%"
if not defined COURIER_NO_PAUSE (
  echo.
  echo Press any key to close this window.
  pause >nul
)
exit /b %RESULT%
