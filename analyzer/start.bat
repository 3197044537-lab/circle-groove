@echo off
rem CircleGroove analyzer launcher (double-click). Needs setup.ps1 run once.
powershell -ExecutionPolicy Bypass -File "%~dp0start.ps1" %*
pause
