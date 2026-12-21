@echo off
call "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat" >nul
set RUSTUP_HOME=C:\actions-runner\_work\_tool\cipherline-next\rustup
set CARGO_HOME=C:\Users\dawson\cl-blender\nshare\cargo-home
set PATH=C:\actions-runner\_work\_tool\cipherline-next\rustup\toolchains\stable-x86_64-pc-windows-msvc\bin;%PATH%
set CARGO_TARGET_DIR=C:\Users\dawson\cl-blender\rig\target
cd /d C:\Users\dawson\cl-blender\rig\src
cargo test --release --lib --no-default-features -- pacer share_encode 2>&1
echo test exit %ERRORLEVEL%
