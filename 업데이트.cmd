@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo === 일잘랩 공문우체국 업데이트 확인 ===
echo 기존 메일·설정·공유 링크(data 폴더)는 안전하게 유지됩니다.
echo.
node lib\updater.mjs --apply
echo.
pause
