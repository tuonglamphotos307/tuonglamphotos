@echo off
title Build DriveDock exe
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo Chua cai Node.js. Hay cai Node.js ban "LTS" tai https://nodejs.org roi chay lai file nay.
  echo.
  start https://nodejs.org
  pause
  exit /b 1
)

if not exist "node_modules\electron\package.json" (
  echo.
  echo Lan dau: dang tai cac thanh phan can thiet, mat vai phut...
  echo.
  call npm install
  if errorlevel 1 (
    echo Cai dat bi loi. Hay chup anh cua so nay gui lai.
    pause
    exit /b 1
  )
)

echo.
echo Dang tao file exe, mat khoang 3-6 phut. Dung tat cua so nay.
echo.
call npm run dist:win
if errorlevel 1 (
  echo.
  echo Build bi loi. Hay chup anh cua so nay gui lai.
  pause
  exit /b 1
)

echo.
echo XONG. Cac file exe nam trong thu muc "dist":
echo   DriveDock-Setup-x.y.z.exe     = ban cai dat (co shortcut Start Menu)
echo   DriveDock-Portable-x.y.z.exe  = ban chay thang, khong can cai
echo.
start "" "%~dp0dist"
pause
