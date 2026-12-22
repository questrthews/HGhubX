@echo off
rem Runs the previous Windows app, which opens the English library in its own window.
set "HGHUB_NATIVE_EXE=%~dp0runtime.local\native\3.8.2\hghubx.exe"
call "%~dp0start-web.cmd"
