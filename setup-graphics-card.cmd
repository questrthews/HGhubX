@echo off
rem Lets subtitles use this PC's NVIDIA graphics card. Everything is installed inside this folder.
setlocal
cd /d "%~dp0"
if exist "%~dp0runtime.local\settings.cmd" call "%~dp0runtime.local\settings.cmd"
set "PY=%~dp0runtime.local\whisper\Scripts\python.exe"
if not exist "%PY%" (
  echo Speech recognition is not installed in runtime.local\whisper.
  pause
  exit /b 1
)
set "TMP=%~dp0runtime.local\setup-temp"
set "TEMP=%TMP%"
if not exist "%TMP%" mkdir "%TMP%"
echo Downloading NVIDIA's speech libraries from pypi.org (about 1.3 GB)...
"%PY%" -m pip install --no-cache-dir --only-binary=:all: nvidia-cublas-cu12==12.9.1.4 nvidia-cudnn-cu12==9.10.2.21
if errorlevel 1 echo The download did not finish. Subtitles keep using the processor. Run this again to retry.
"%PY%" "%~dp0scripts\check-graphics-card.py"
node "%~dp0scripts\check-translation-servers.mjs"
echo.
pause
