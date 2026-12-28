@echo off
rem Shows how long each subtitle step took. Read-only: no names, no subtitle text, nothing sent anywhere.
setlocal
if exist "%~dp0runtime.local\settings.cmd" call "%~dp0runtime.local\settings.cmd"
node "%~dp0scripts\subtitle-timings.mjs"
echo.
pause
