@echo off
setlocal
chcp 65001 >nul
set "PYTHONUTF8=1"
set "PYTHONIOENCODING=utf-8"
title Tech Supply Chain Atlas - Update Market Financials

set "REPO_DIR=%~dp0"
set "PY_EXE=%REPO_DIR%backend\.venv\Scripts\python.exe"
set "ETL_SCRIPT=%REPO_DIR%backend\scripts\fetch_financials.py"
set "INIT_SCRIPT=%REPO_DIR%backend\init_db.py"

if not exist "%PY_EXE%" (
    echo [ERROR] Python virtual environment not found: "%PY_EXE%"
    echo Please create backend\.venv and install backend\requirements.txt first.
    echo.
    pause
    exit /b 1
)

echo ======================================================================
echo  Tech Supply Chain Atlas - Live Financials ^& Valuation Refresh
echo ======================================================================
echo.
echo [1/2] Fetching latest 4Q GAAP TTM financials and market valuations...
"%PY_EXE%" "%ETL_SCRIPT%" --strict-gate
if errorlevel 1 (
    echo.
    echo [ERROR] Financials ETL failed or did not pass strict anomaly gate. Database was not modified.
    pause
    exit /b 1
)

echo.
echo [2/2] Rebuilding backend\atlas.db from updated snapshot...
"%PY_EXE%" "%INIT_SCRIPT%"
if errorlevel 1 (
    echo.
    echo [ERROR] Database rebuild failed.
    pause
    exit /b 1
)

echo.
echo [SUCCESS] Financials snapshot and local atlas.db refreshed successfully.
echo Press any key to close...
pause >nul
endlocal
