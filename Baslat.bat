@echo off
setlocal EnableDelayedExpansion
chcp 65001 >nul
cd /d "%~dp0"

set "PORT=8765"
if not "%~1"=="" set "PORT=%~1"

:: Hedef portta onceki JiraNote surecini temiz kapat
for /f "tokens=5" %%a in ('netstat -ano 2^>nul ^| findstr /R /C:":%PORT% .*LISTENING"') do (
  taskkill /F /PID %%a >nul 2>&1
)

:: Python 3 calistiricisini bul (py -3, python, python3)
where py >nul 2>&1
if %errorlevel%==0 (
  py -3 server.py --port %PORT% --open
  goto :end
)

where python >nul 2>&1
if %errorlevel%==0 (
  python server.py --port %PORT% --open
  goto :end
)

where python3 >nul 2>&1
if %errorlevel%==0 (
  python3 server.py --port %PORT% --open
  goto :end
)

echo.
echo [JiraNote] Python 3 bulunamadi!
echo Lutfen https://www.python.org/downloads/windows/ veya Microsoft Store uzerinden Python 3 kurun.
echo Kurulumda "Add Python to PATH" secenegini isaretleyin.
echo.
pause

:end
endlocal
