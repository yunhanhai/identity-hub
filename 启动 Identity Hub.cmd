@echo off
setlocal
set "HUB_REPO=%~dp0."
set "HUB_ELECTRON=%HUB_REPO%\node_modules\electron\dist\electron.exe"

if not exist "%HUB_ELECTRON%" goto missing_electron
if not exist "%HUB_REPO%\dist-electron\main.cjs" goto missing_build
if not exist "%HUB_REPO%\dist-electron\preload.cjs" goto missing_build
if not exist "%HUB_REPO%\dist\index.html" goto missing_build

set "ELECTRON_RUN_AS_NODE="
start "" /D "%HUB_REPO%" "%HUB_ELECTRON%" "%HUB_REPO%"
exit /b %errorlevel%

:missing_electron
echo The Electron runtime is missing. See the setup steps in README.md.
pause
exit /b 1

:missing_build
echo The app build is missing. Run pnpm build in the Identity Hub repository.
pause
exit /b 1
