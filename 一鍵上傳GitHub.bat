@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion

REM 1. 自動切換到腳本所在資料夾
cd /d "%~dp0"
echo ================================================
echo   多益文法微課程 - 一鍵上傳 GitHub
echo ================================================
echo 目前資料夾: %cd%
echo.

REM 確認是否在 Git 儲存庫內
git rev-parse --is-inside-work-tree >nul 2>&1
if errorlevel 1 (
    echo [錯誤] 此資料夾不是 Git 儲存庫，請先確認專案設定。
    goto :END_FAIL
)

REM 2. 自動執行 git add .
echo [步驟 1/3] 正在加入所有變更 (git add .)...
git add .
if errorlevel 1 (
    echo [錯誤] git add 執行失敗！
    goto :END_FAIL
)

REM 3. 檢查是否有變更，並以當下日期時間作為 commit 訊息
git diff --cached --quiet
if errorlevel 1 (
    for /f "delims=" %%i in ('powershell -NoProfile -Command "Get-Date -Format 'yyyy-MM-dd HH:mm:ss'"') do set "NOW=%%i"
    if "!NOW!"=="" set "NOW=%date% %time%"
    echo [步驟 2/3] 正在建立提交 (commit 訊息: !NOW!)...
    git commit -m "!NOW!"
    if errorlevel 1 (
        echo [錯誤] git commit 執行失敗！
        goto :END_FAIL
    )
) else (
    echo [步驟 2/3] 沒有新的檔案變更需要 commit，將直接檢查是否需推送。
)

REM 4. 自動推送至 origin main
echo [步驟 3/3] 正在推送到 GitHub (git push origin main)...
git push origin main
if errorlevel 1 (
    echo.
    echo ================================================
    echo   [失敗] 上傳 GitHub 時發生錯誤！
    echo   請檢查上方錯誤訊息、網路連線或 GitHub 權限。
    echo ================================================
    goto :END_PAUSE
)

echo.
echo ================================================
echo   [成功] 已成功同步上傳至 GitHub (origin/main)！
echo ================================================
goto :END_PAUSE

:END_FAIL
echo.
echo ================================================
echo   [失敗] 上傳流程已中止，請檢查上方錯誤訊息。
echo ================================================

:END_PAUSE
echo.
pause
endlocal
