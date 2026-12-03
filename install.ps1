$ErrorActionPreference = "Stop"

$RepoUrl = if ($env:CODEX_OVERVIEW_REPO) { $env:CODEX_OVERVIEW_REPO } else { "https://github.com/ghy065178-blip/codex-overview-panel.git" }
$CodexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $HOME ".codex" }
$InstallDir = Join-Path $CodexHome "plugins\local\codex-overview-panel"

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  throw "未检测到 Node.js，请先安装 Node.js >= 22.5.0 (https://nodejs.org)。"
}

if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  throw "未检测到 git，请先安装 git。"
}

$ParentDir = Split-Path -Parent $InstallDir
New-Item -ItemType Directory -Force -Path $ParentDir | Out-Null

if (Test-Path (Join-Path $InstallDir ".git")) {
  Write-Host "正在更新已安装的 codex-overview-panel ..."
  git -C $InstallDir pull --ff-only
} else {
  if (Test-Path $InstallDir) {
    Remove-Item -Recurse -Force $InstallDir
  }
  Write-Host "正在克隆 codex-overview-panel 到 $InstallDir ..."
  git clone --depth 1 $RepoUrl $InstallDir
}

node (Join-Path $InstallDir "scripts\install.mjs")
