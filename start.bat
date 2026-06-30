@echo off
title Riot LoL Stats
cd /d "%~dp0"

if not exist ".riot_key" (
  if "%RIOT_API_KEY%"=="" (
    echo.
    echo  [!] Nema API kljuca.
    echo      Napravi fajl ".riot_key" u ovom folderu i nalepi u njega svoj RGAPI- kljuc
    echo      sa https://developer.riotgames.com  ^(vidi README.md^).
    echo.
    pause
  )
)

echo.
echo  Pokrecem server... otvaram http://localhost:5173 u browseru.
echo  (Da zaustavis server, zatvori ovaj prozor ili pritisni Ctrl+C.)
echo.
start "" "http://localhost:5173"
node server.js
pause
