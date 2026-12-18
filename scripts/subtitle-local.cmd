@echo off
setlocal
if exist "%~dp0..\runtime.local\settings.cmd" call "%~dp0..\runtime.local\settings.cmd"
node "%~dp0subtitle-local.mjs" %*
exit /b %errorlevel%
