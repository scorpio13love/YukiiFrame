@echo off
setlocal
set "PYTHONUTF8=1"
pushd "%~dp0" || exit /b 1
set "YUKII_PY="
if exist ".venv\Scripts\python.exe" set "YUKII_PY=.venv\Scripts\python.exe"
if not defined YUKII_PY if exist "..\python\python.exe" set "YUKII_PY=..\python\python.exe"
if defined YUKII_PY goto run
where.exe py.exe >nul 2>&1
if not errorlevel 1 (
    py.exe -3 launch.py %*
    goto finish
)
for /f "delims=" %%P in ('where.exe python.exe 2^>nul ^| findstr.exe /i /v "WindowsApps"') do if not defined YUKII_PY set "YUKII_PY=%%P"
if defined YUKII_PY goto run
echo Python 3.11+ not found. See README.md for setup instructions.
popd
pause
exit /b 1
:run
"%YUKII_PY%" launch.py %*
:finish
set "YUKII_RESULT=%errorlevel%"
popd
if not "%YUKII_RESULT%"=="0" pause
exit /b %YUKII_RESULT%
