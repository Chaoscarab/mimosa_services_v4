# Mimosa Services v3 - Deployment Script (Windows)
# This script installs all dependencies and reloads PM2 processes

Write-Host "==========================================" -ForegroundColor Cyan
Write-Host "  Mimosa Services v3 - Deployment" -ForegroundColor Cyan
Write-Host "==========================================" -ForegroundColor Cyan
Write-Host ""

# Check if we're in the right directory
if (-not (Test-Path "index.js")) {
    Write-Host "❌ Error: index.js not found. Are you in the project root?" -ForegroundColor Red
    exit 1
}

# Install root dependencies
Write-Host "📦 Installing root dependencies..." -ForegroundColor Yellow
npm install
if ($LASTEXITCODE -eq 0) {
    Write-Host "✅ Root dependencies installed" -ForegroundColor Green
} else {
    Write-Host "❌ Failed to install root dependencies" -ForegroundColor Red
    exit 1
}
Write-Host ""

# Install devTestAPI dependencies
if (Test-Path "devTestAPI") {
    Write-Host "📦 Installing devTestAPI dependencies..." -ForegroundColor Yellow
    Push-Location devTestAPI
    npm install
    $devApiExitCode = $LASTEXITCODE
    Pop-Location
    
    if ($devApiExitCode -eq 0) {
        Write-Host "✅ devTestAPI dependencies installed" -ForegroundColor Green
    } else {
        Write-Host "❌ Failed to install devTestAPI dependencies" -ForegroundColor Red
        exit 1
    }
    Write-Host ""
} else {
    Write-Host "⚠️  Warning: devTestAPI directory not found" -ForegroundColor Yellow
}

# Check if PM2 is installed
$pm2Installed = Get-Command pm2 -ErrorAction SilentlyContinue
if (-not $pm2Installed) {
    Write-Host "❌ PM2 is not installed. Install it with: npm install -g pm2" -ForegroundColor Red
    exit 1
}

# Reload PM2 processes
Write-Host "🔄 Reloading PM2 processes..." -ForegroundColor Yellow
pm2 reload ecosystem.config.js --update-env
if ($LASTEXITCODE -eq 0) {
    Write-Host "✅ PM2 processes reloaded" -ForegroundColor Green
} else {
    Write-Host "⚠️  PM2 reload completed with warnings" -ForegroundColor Yellow
}
Write-Host ""

# Show PM2 status
Write-Host "📊 Current PM2 Status:" -ForegroundColor Cyan
pm2 status

Write-Host ""
Write-Host "==========================================" -ForegroundColor Cyan
Write-Host "  Deployment Complete! 🎉" -ForegroundColor Cyan
Write-Host "==========================================" -ForegroundColor Cyan
Write-Host ""
Write-Host "Next steps:"
Write-Host "  1. Check logs: pm2 logs"
Write-Host "  2. Monitor: pm2 monit"
Write-Host "  3. Health check: curl http://localhost:3000/health | jq"
Write-Host ""
