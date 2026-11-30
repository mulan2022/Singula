#Requires -Version 5.1
$ErrorActionPreference = 'Stop'

$GatewayDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $GatewayDir

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host '未检测到 Node.js，请先安装 Node.js 24 或更高版本：https://nodejs.org/' -ForegroundColor Red
  exit 1
}

$nodeMajor = [int]((node -p "process.versions.node.split('.')[0]").Trim())
if ($nodeMajor -lt 24) {
  Write-Host "当前 Node.js 主版本为 v$nodeMajor，Singula Gateway 需要 Node.js >= 24。" -ForegroundColor Red
  exit 1
}

if (-not (Test-Path (Join-Path $GatewayDir 'node_modules'))) {
  Write-Host '首次运行，正在安装 Singula Gateway 依赖...' -ForegroundColor Cyan
  npm install
}

npm run setup -- @args
