@echo off
setlocal DisableDelayedExpansion
pushd "%~dp0" || goto :failed
where node.exe >nul 2>&1 || (
    echo Node.js was not found. Install Node.js 22.12 or later and reopen this launcher.
    goto :failed_in_project
)
where npm.cmd >nul 2>&1 || (
    echo npm was not found. Install Node.js with npm and reopen this launcher.
    goto :failed_in_project
)
node scripts\start-windows.js
if errorlevel 1 goto :failed_in_project
popd
exit /b 0

:failed_in_project
popd
:failed
echo AssetViewer could not complete startup.
pause
exit /b 1
