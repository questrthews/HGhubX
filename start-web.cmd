@echo off
cd /d "%~dp0"
if exist "%~dp0runtime.local\settings.cmd" call "%~dp0runtime.local\settings.cmd"
if not defined HGHUB_HOST set "HGHUB_HOST=0.0.0.0"
node scripts\start-english.mjs
pause
