@echo off
cd /d "%~dp0"
start "" /min cmd /c "timeout /t 2 >nul & start http://127.0.0.1:8787/"
InferFlow.exe
pause
