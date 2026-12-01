#Requires -Version 5.1
$ErrorActionPreference = 'Stop'

if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) {
  Write-Error 'Node.js 24 or newer is required: https://nodejs.org/'
  exit 1
}

& node.exe (Join-Path $PSScriptRoot 'src/launch.js') @args
exit $LASTEXITCODE
