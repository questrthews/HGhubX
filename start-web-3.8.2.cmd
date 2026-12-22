@echo off
rem Runs the one-window app from before the 3.9.3 update.
set "HGHUB_NATIVE_EXE=%~dp0runtime.local\native\3.8.2-one-window\hghubx.exe"
call "%~dp0start-web.cmd"
