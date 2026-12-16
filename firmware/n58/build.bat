@echo off
rem Builds the N58 firmware with the Neoway OpenCPU SDK.
rem   firmware\n58\build.bat [sdk folder]      default: %N58_SDK%, else D:\N58_SDK
rem The SDK (about 1 GB, compiler included) stays outside the repository. This script copies
rem src\main.c and CMakeLists.txt into it, builds there, and copies the result to firmware\n58\out\.
setlocal
set HERE=%~dp0
set SDK=%~1
if "%SDK%"=="" set SDK=%N58_SDK%
if "%SDK%"=="" set SDK=D:\N58_SDK
if not exist "%SDK%\tools\core_launch.bat" (
  echo N58 SDK not found in "%SDK%". Pass its folder as the first argument or set N58_SDK.
  exit /b 1
)
copy /Y "%HERE%src\main.c" "%SDK%\main.c" >nul || exit /b 1
copy /Y "%HERE%CMakeLists.txt" "%SDK%\CMakeLists.txt" >nul || exit /b 1
pushd "%SDK%"
if exist out rmdir /s /q out
call tools\core_launch.bat
cd out\appimage_release
cmake ..\.. -G Ninja -U BUILD_CUST_PROJ > ..\..\log.txt 2>&1 || (popd & echo cmake failed, see "%SDK%\log.txt" & exit /b 1)
ninja >> ..\..\log.txt 2>&1 || (popd & echo build failed, see "%SDK%\log.txt" & exit /b 1)
cd hex
copy /Y /B ..\..\..\tools\win32\target-upgrade.xml target-upgrade.xml >nul
nwy_mkpackage.exe >nul
popd
if not exist "%HERE%out" mkdir "%HERE%out"
copy /Y "%SDK%\out\appimage_release\hex\SATVAM_WD_N58_*.pac" "%HERE%out\" >nul
copy /Y "%SDK%\out\appimage_release\hex\SATVAM_WD_N58_*.img" "%HERE%out\" >nul
echo Built: %HERE%out
dir /b "%HERE%out"
