# CircleGroove analyzer service launcher (Windows).
# Usage:  powershell -ExecutionPolicy Bypass -File start.ps1 [-Port 8765]
# Needs:  dependencies installed via setup.ps1 (creates .venv next to this file).
param([int]$Port = 8765)
$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$vpy = Join-Path $here ".venv\Scripts\python.exe"
if (-not (Test-Path $vpy)) {
  Write-Host "analyzer/.venv not found. Run setup.ps1 first."
  exit 1
}
Set-Location $here
Write-Host "CircleGroove analyzer on http://127.0.0.1:$Port"
& $vpy -m uvicorn app:app --host 127.0.0.1 --port $Port
