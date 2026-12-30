@echo off
setlocal
set "YUKII_RUNTIME=editor"
set "YUKII_EDITOR_HOME=%~dp0..\Data"
set "YUKII_PORT="
cd /d "%~dp0" || exit /b 1
"runtime\python.exe" -B -X utf8 -c "import render; render.tools()" >nul 2>&1
if not errorlevel 1 goto launch
echo FFmpeg and FFprobe are required for video export.
echo Install them with winget install --id Gyan.FFmpeg --exact
:launch
"runtime\python.exe" -B -X utf8 launch.py %*
if errorlevel 1 pause
