# PM2 Quick Start Script for Mimosa Services

Write-Host "========================================" -ForegroundColor Cyan
Write-Host "Mimosa Services - PM2 Deployment" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan
Write-Host ""

# Check if PM2 is installed
$pm2Installed = Get-Command pm2 -ErrorAction SilentlyContinue

if (-not $pm2Installed) {
    Write-Host "❌ PM2 is not installed." -ForegroundColor Red
    Write-Host "📦 Installing PM2 globally..." -ForegroundColor Yellow
    npm install -g pm2
    
    if ($LASTEXITCODE -eq 0) {
        Write-Host "✅ PM2 installed successfully!" -ForegroundColor Green
    } else {
        Write-Host "❌ Failed to install PM2. Please run: npm install -g pm2" -ForegroundColor Red
        exit 1
    }
} else {
    Write-Host "✅ PM2 is already installed" -ForegroundColor Green
}

Write-Host ""
Write-Host "Starting services with PM2..." -ForegroundColor Yellow
Write-Host ""

# Start services
pm2 start ecosystem.config.js

Write-Host ""
Write-Host "========================================" -ForegroundColor Cyan
Write-Host "Services Status:" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan
pm2 status

Write-Host ""
Write-Host "========================================" -ForegroundColor Cyan
Write-Host "Next Steps:" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan
Write-Host "1. View logs:        pm2 logs" -ForegroundColor White
Write-Host "2. Monitor:          pm2 monit" -ForegroundColor White
Write-Host "3. Stop all:         pm2 stop all" -ForegroundColor White
Write-Host "4. Restart all:      pm2 restart all" -ForegroundColor White
Write-Host "5. Save config:      pm2 save" -ForegroundColor White
Write-Host "6. Enable auto-start: pm2 startup" -ForegroundColor White
Write-Host ""
Write-Host "📚 Full documentation: PM2_DEPLOYMENT.md" -ForegroundColor Yellow
Write-Host "========================================" -ForegroundColor Cyan
