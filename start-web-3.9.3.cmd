@echo off
rem Runs the one-window app from before the 3.10.0 update.
set "HGHUB_NATIVE_EXE=%~dp0runtime.local\native\3.9.3-one-window\hghubx.exe"
call "%~dp0start-web.cmd"
