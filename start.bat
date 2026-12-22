@echo off
title LUMEYRA CINEMA - Auto Frame & Google Drive
echo Menjalankan server lokal di http://localhost:4173 ...
start "" "http://localhost:4173"
node "%~dp0server.js"
pause

