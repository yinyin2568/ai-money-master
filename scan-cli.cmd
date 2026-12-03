@echo off
setlocal
if not "%~1"=="" goto command
node "%~dp0dist-electron\electron\cli.js" cli scan
set "scan_exit=%errorlevel%"
pause
exit /b %scan_exit%

:command
node "%~dp0dist-electron\electron\cli.js" cli %*
exit /b %errorlevel%
