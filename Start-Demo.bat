@echo off
title SAARTHI Live server - keep this window open
cd /d "%~dp0"
echo Starting SAARTHI Live on http://localhost:8767 ...
echo Keep this window open during the demo. Close it to stop.
rem after 3 seconds, open the login page in three tabs: controller, police, citizen
start "" /min powershell -NoProfile -Command "Start-Sleep 3; 1..3 | ForEach-Object { Start-Process 'http://localhost:8767/' }"
python tools\serve.py 8767
pause
