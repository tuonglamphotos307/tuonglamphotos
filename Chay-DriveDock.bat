@echo off
title DriveDock
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo Chua cai Node.js tren may nay.
  echo Hay tai va cai Node.js ban "LTS" tai https://nodejs.org
  echo Cai xong, bam dup lai file Chay-DriveDock.bat nay.
  echo.
  start https://nodejs.org
  pause
  exit /b 1
)

if not exist "node_modules\electron\package.json" (
  echo.
  echo Lan dau chay: dang tai cac thanh phan can thiet.
  echo Viec nay mat khoang 2-5 phut, can co mang. Dung tat cua so nay.
  echo Sau do app con tai them mot goi khoang 100 MB o lan mo dau tien.
  echo.
  call npm install
  if errorlevel 1 (
    echo.
    echo Cai dat bi loi. Hay chup anh cua so nay gui lai cho nguoi ho tro.
    pause
    exit /b 1
  )
)

echo.
echo Dang mo DriveDock... Giu cua so den nay mo trong luc dung app.
echo.
call npm start
if errorlevel 1 (
  echo.
  echo DriveDock bi loi khi chay. Hay chup anh cua so nay gui lai.
  pause
)
