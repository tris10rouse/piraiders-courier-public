@echo off
rem PiRaiders Courier: stop it, remove its Startup shortcut, then remove this whole folder (its settings, logs and
rem kept previous versions with it). Nothing outside this folder and that one shortcut is touched.
rem No setlocal: its end would go back to the folder a double-click starts in, this one, and Windows then keeps it.
"%~dp0program\node\node.exe" "%~dp0program\app\packaging\uninstall.js"
if errorlevel 1 goto refused
set "HERE=%~dp0"
set "HERE=%HERE:~0,-1%"
cd /d "%TEMP%"
rem The folder holds this file: end the script first, then remove the folder (a known cmd idiom). The rest of the
rem line still runs: UNINSTALLED only once the folder is really gone, else NOT_ALL_REMOVED (something in it is open).
(goto) 2>nul & rmdir /s /q "%HERE%" 2>nul & (if exist "%HERE%\" (echo NOT_ALL_REMOVED) else (echo UNINSTALLED)) & (if not defined COURIER_NO_PAUSE (echo Press any key to close this window.& pause >nul))
:refused
if not defined COURIER_NO_PAUSE (
  echo Press any key to close this window.
  pause >nul
)
exit /b 1
