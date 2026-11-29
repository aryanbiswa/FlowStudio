@echo off
cd /d "%~dp0"
"C:\Program Files\nodejs\node.exe" server.js >> "data\server.log" 2>&1
