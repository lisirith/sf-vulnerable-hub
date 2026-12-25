@echo off
setlocal
cd /d "%~dp0"
set "SF_NEIGHBOR_NODE="
for /f "delims=" %%N in ('where node 2^>nul') do if not defined SF_NEIGHBOR_NODE set "SF_NEIGHBOR_NODE=%%N"
if not defined SF_NEIGHBOR_NODE (
  echo Node.js was not found. Install Node.js from https://nodejs.org and try again.
  pause
  exit /b 1
)
"%SF_NEIGHBOR_NODE%" tools\home-check.cjs --remove
pause
