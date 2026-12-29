@echo off
setlocal
cd /d "%~dp0"
set "PY=python"
if exist "..\python\python.exe" set "PY=..\python\python.exe"
if exist ".venv\Scripts\python.exe" set "PY=.venv\Scripts\python.exe"
"%PY%" launch.py
if errorlevel 1 pause
