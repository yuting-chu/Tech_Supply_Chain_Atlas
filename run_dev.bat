@echo off
setlocal
chcp 65001 >nul
title Tech Supply Chain Atlas - Dev Server

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0run_dev.ps1"
if errorlevel 1 (
    echo.
    echo [ERROR] Startup failed. Press any key to close...
    pause >nul
)
endlocal
