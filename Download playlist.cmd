@echo off
setlocal
cd /d "%~dp0"
title PocketMix - Offline music
node playlist.mjs
echo.
pause
