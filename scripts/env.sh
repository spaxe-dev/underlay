#!/usr/bin/env bash
# Source this before running npm/cargo/tauri commands from Git Bash.
# Keeps dependencies, caches, temp files, and build output inside the repo.

PROJECT_ROOT_UNIX="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROJECT_ROOT="$(cygpath -w "$PROJECT_ROOT_UNIX" 2>/dev/null || printf '%s' "$PROJECT_ROOT_UNIX")"
export PROJECT_ROOT PROJECT_ROOT_UNIX
export TEMP="$PROJECT_ROOT\\temp"
export TMP="$PROJECT_ROOT\\temp"
export TMPDIR="$PROJECT_ROOT_UNIX/temp"
export npm_config_cache="$PROJECT_ROOT\\cache\\npm"
export npm_config_tmp="$PROJECT_ROOT\\temp"
export CARGO_HOME="$PROJECT_ROOT\\cache\\cargo"
export CARGO_TARGET_DIR="$PROJECT_ROOT_UNIX/build/tauri-target"
export WEBVIEW2_USER_DATA_FOLDER="$PROJECT_ROOT\\userdata\\webview2"
export UNDERLAY_DATA_DIR="$PROJECT_ROOT\\userdata"
mkdir -p "$PROJECT_ROOT_UNIX"/{temp,cache/npm,cache/cargo,build,logs,userdata,artifacts}
