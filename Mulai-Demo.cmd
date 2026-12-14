@echo off
setlocal
cd /d "%~dp0"
if defined JAVA_HOME set "PATH=%JAVA_HOME%\bin;%PATH%"
if not exist backend\node_modules\express call npm ci --prefix backend --ignore-scripts --no-audit --no-fund
if errorlevel 1 goto gagal
if not exist firebase\node_modules\firebase-admin call npm ci --prefix firebase --ignore-scripts --no-audit --no-fund
if errorlevel 1 goto gagal
cd firebase
set "GB_FIREBASE=emulator"
call npx --yes firebase-tools@15.39.0 emulators:exec --only database --project demo-greenbuilding "node ../backend/demo.js"
if not errorlevel 1 exit /b 0
:gagal
echo Periksa Node.js, npm, Java 21, koneksi internet dan port. Baca 01-INTEGRASI-FIREBASE.md.
pause
exit /b 1
