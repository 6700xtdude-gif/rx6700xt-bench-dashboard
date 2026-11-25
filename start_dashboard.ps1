param(
    [int]$Port = 6700
)

$ErrorActionPreference = "Stop"
$env:PORT = "$Port"

Write-Host "RX 6700 XT Benchmark Dashboard starting on port $Port..." -ForegroundColor Green
Write-Host "  NeckBeard Terminal : http://127.0.0.1:$Port/neckbeard" -ForegroundColor Cyan
Write-Host "  Troglodyte Cards   : http://127.0.0.1:$Port/troglodyte" -ForegroundColor Cyan
Write-Host "  Shared Bench JSON  : http://127.0.0.1:$Port/rx6700xt_llm_bench.json" -ForegroundColor DarkGray

Push-Location $PSScriptRoot
try {
    & node server.js
} finally {
    Pop-Location
}
