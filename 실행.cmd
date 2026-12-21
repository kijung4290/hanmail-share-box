@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 일잘랩 공문우체국 서버를 시작합니다... (http://127.0.0.1:8799)
echo 이 창을 닫으면 로컬 서버와 외부 공유 링크가 중지됩니다.
start "" "http://127.0.0.1:8799"
node server.mjs
pause
