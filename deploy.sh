#!/bin/bash

# Mimosa Services v3 - Deployment Script
# This script installs all dependencies and reloads PM2 processes

set -e  # Exit on error

echo "=========================================="
echo "  Mimosa Services v3 - Deployment"
echo "=========================================="
echo ""

# Check if we're in the right directory
if [ ! -f "index.js" ]; then
    echo "❌ Error: index.js not found. Are you in the project root?"
    exit 1
fi

# Install root dependencies
echo "📦 Installing root dependencies..."
npm install
echo "✅ Root dependencies installed"
echo ""

# Install devTestAPI dependencies
if [ -d "devTestAPI" ]; then
    echo "📦 Installing devTestAPI dependencies..."
    cd devTestAPI
    npm install
    cd ..
    echo "✅ devTestAPI dependencies installed"
    echo ""
else
    echo "⚠️  Warning: devTestAPI directory not found"
fi

# Check if PM2 is installed
if ! command -v pm2 &> /dev/null; then
    echo "❌ PM2 is not installed. Install it with: npm install -g pm2"
    exit 1
fi

# Reload PM2 processes
echo "🔄 Reloading PM2 processes..."
pm2 reload ecosystem.config.js --update-env
echo "✅ PM2 processes reloaded"
echo ""

# Show PM2 status
echo "� Setting up log directories..."
mkdir -p logs/app logs/email logs/manager logs/pool logs/socket logs/pm2
chmod -R 755 logs/

echo "�📊 Current PM2 Status:"
pm2 status

echo ""
echo "=========================================="
echo "  Deployment Complete! 🎉"
echo "=========================================="
echo ""
echo "Next steps:"
echo "  1. Check logs: pm2 logs"
echo "  2. Monitor: pm2 monit"
echo "  3. Health check: curl http://localhost:3000/health"
echo ""
