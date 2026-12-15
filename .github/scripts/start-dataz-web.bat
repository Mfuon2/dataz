@echo off
setlocal EnableDelayedExpansion

for %%A in (%*) do (
    if /I "%%~A"=="-h" goto :help
    if /I "%%~A"=="--help" goto :help
    if /I "%%~A"=="/help" goto :help
)
goto :main

:help
echo Usage: start.bat [OPTION]
echo.
echo Start the dataz browser service.
echo.
echo Options:
echo   -h, --help, /help  Show this help message and exit.
echo.
echo Environment variables:
echo   DATAZ_PORT              Listen port (default: 4224)
echo   DATAZ_DATA_DIR          Data directory (default: package-dir\data)
echo   DATAZ_PUBLIC_BASE_PATH  URL path prefix (default: /)
echo   DATAZ_PASSWORD          Set the Web login password
echo   DATAZ_DISABLE_PASSWORD  Set to 1 to disable login protection
echo   RUST_LOG              Configure backend log filtering
echo   RUST_BACKTRACE        Set to 1 to include Rust backtraces
echo.
echo Examples:
echo   set DATAZ_PORT=8080 ^&^& start.bat
echo   set RUST_LOG=dataz_web=debug,tower_http=info ^&^& start.bat
exit /b 0

:main

:: 脚本所在目录（等价于 ROOT）
set ROOT=%~dp0
:: 去掉末尾反斜杠
set ROOT=%ROOT:~0,-1%

set DBX_PACKAGE_ROOT=%ROOT%

:: static dir
if "%DATAZ_STATIC_DIR%"=="" (
    :: dist静态资源文件已直接嵌入到二进制文件中，环境变量中没有设置的话，直接用二进制中的静态文件
    rem set DATAZ_STATIC_DIR=%ROOT%\dist
)
:: data dir
if "%DATAZ_DATA_DIR%"=="" (
    set DATAZ_DATA_DIR=%ROOT%\data
)

:: port
if "%DATAZ_PORT%"=="" (
    set DATAZ_PORT=4224
)

:: base path
set BASE_PATH=%DATAZ_PUBLIC_BASE_PATH%
if "%BASE_PATH%"=="" set BASE_PATH=/

:: 如果不是以 / 开头，补上 /
echo %BASE_PATH% | findstr /r "^/" >nul || (
    set BASE_PATH=/!BASE_PATH!
)

echo DATAZ_DATA_DIR=%DATAZ_DATA_DIR%
echo dataz browser UI: http://127.0.0.1:%DATAZ_PORT%%BASE_PATH%

cd /d "%ROOT%"

:: 执行程序
dataz-web.exe %*
