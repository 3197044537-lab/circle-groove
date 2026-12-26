# CircleGroove analyzer - one-time dependency installer (Windows).
# Usage:  powershell -ExecutionPolicy Bypass -File setup.ps1 -Python "C:\path\to\python.exe" [-Proxy http://127.0.0.1:7890]
param(
  [string]$Python = "python",
  [string]$Proxy = ""
)
$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$venv = Join-Path $here ".venv"
$vpy = Join-Path $venv "Scripts\python.exe"
if (-not (Test-Path $vpy)) { & $Python -m venv $venv }
$pipArgs = @()
if ($Proxy) { $pipArgs = @("--proxy", $Proxy) }
& $vpy -m pip install @pipArgs --upgrade pip
& $vpy -m pip install @pipArgs torch torchaudio --index-url https://download.pytorch.org/whl/cpu
& $vpy -m pip install @pipArgs -r (Join-Path $here "requirements.txt")
# ADTOF drum transcription (PyTorch port) is not on PyPI: install from the bundled source tree if present
$adtofSrc = Join-Path $here "vendor\ADTOF-pytorch_extract\ADTOF-pytorch-main"
if (Test-Path $adtofSrc) { & $vpy -m pip install @pipArgs $adtofSrc }
Write-Host "CircleGroove analyzer dependencies installed."
