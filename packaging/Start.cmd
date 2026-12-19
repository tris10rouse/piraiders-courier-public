@echo off
rem PiRaiders Courier: what the Startup shortcut runs at sign-in (rows C-010, C-039). If an update was cut off between
rem its two renames (no program folder, the version before still in program.old), the version before is put back first.
setlocal
if not exist "%~dp0program\" if exist "%~dp0program.old\app\" move "%~dp0program.old" "%~dp0program" >nul
if not exist "%~dp0program\node\node.exe" exit /b 1
"%~dp0program\node\node.exe" "%~dp0program\app\src\app\watcher.js" --detach