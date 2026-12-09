@echo off
setlocal
chcp 65001 >nul
set "LP_NODE=%USERPROFILE%\.living\product\node\node.exe"
if not exist "%LP_NODE%" goto missing
"%LP_NODE%" "%~dp0living" %*
exit /b %ERRORLEVEL%
:missing
echo Living Plan이 이 PC에 설치되지 않았다 — 공유받은 묶음의 설치를 실행하세요. 1>&2
exit /b 2
