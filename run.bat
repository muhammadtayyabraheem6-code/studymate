@echo off
rem StudyMate AI: double-click this file to set up and start the website on Windows.
setlocal
cd /d "%~dp0backend"

rem StudyMate needs the standard Python build. The free-threaded build, python3.13t,
rem cannot install some packages yet, so an environment made with it is rebuilt.
if not exist ".venv\Scripts\python.exe" goto makevenv
".venv\Scripts\python.exe" -c "import sys, sysconfig; sys.exit(1 if sysconfig.get_config_var('Py_GIL_DISABLED') else 0)" >nul 2>nul
if not errorlevel 1 goto packages
echo The old Python environment uses the free-threaded Python build. Making a new one ...
rmdir /s /q ".venv"

:makevenv
call :findpython
if not defined PY goto nopython
echo Creating a Python environment in backend\.venv using: %PY%
%PY% -m venv .venv
if errorlevel 1 goto nopython
".venv\Scripts\python.exe" --version

:packages
echo Checking packages. The first run downloads them and takes a few minutes ...
".venv\Scripts\python.exe" -m pip install --disable-pip-version-check -q -r requirements.txt
if errorlevel 1 goto nopackages

if not exist ".env" (
  copy ".env.example" ".env" >nul
  echo.
  echo Notepad will now open backend\.env
  echo Paste your Gemini key right after GEMINI_API_KEY= then save and close Notepad.
  echo A free Groq key after GROQ_API_KEY= gives a backup for when Gemini is busy.
  notepad ".env"
)

echo.
".venv\Scripts\python.exe" check_gemini.py --quick
echo.
echo Starting StudyMate. Your browser opens by itself. Press Ctrl+C here to stop.
".venv\Scripts\python.exe" main.py --open
pause
goto :eof

rem Finds a standard, not free-threaded, Python 3.10 or newer. Sets PY to the command.
:findpython
set "PY="
for %%V in (3.13 3.12 3.14 3.11 3.10) do (
  if not defined PY call :trypy "-V:%%V"
  if not defined PY call :trypy "-%%V"
)
if defined PY goto :eof
python -c "import sys, sysconfig; sys.exit(0 if sys.version_info >= (3, 10) and not sysconfig.get_config_var('Py_GIL_DISABLED') else 1)" >nul 2>nul
if not errorlevel 1 set "PY=python"
goto :eof

:trypy
py %~1 -c "import sys, sysconfig; sys.exit(1 if sysconfig.get_config_var('Py_GIL_DISABLED') else 0)" >nul 2>nul
if not errorlevel 1 set "PY=py %~1"
goto :eof

:nopython
echo.
echo No usable Python was found. StudyMate needs the standard Python 3.10 or newer,
echo not the free-threaded build. Install Python 3.13 from https://www.python.org/downloads/
echo and tick "Add python.exe to PATH" during setup. Then run this file again.
pause
exit /b 1

:nopackages
echo.
echo Installing the packages failed. The lines above say why.
echo If they mention the internet or a timeout, check the connection and run this file again.
pause
exit /b 1
