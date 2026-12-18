@echo off
cd /d "%~dp0"
if exist "%~dp0runtime.local\settings.cmd" call "%~dp0runtime.local\settings.cmd"
node scripts\move-data-folder.mjs %*
pause
