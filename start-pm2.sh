#!/bin/bash

# PM2 Quick Start Script for Mimosa Services

echo "========================================"
echo "Mimosa Services - PM2 Deployment"
echo "========================================"
echo ""

# Check if PM2 is installed
if ! command -v pm2 &> /dev/null
then
    echo "❌ PM2 is not installed."
    echo "📦 Installing PM2 globally..."
    npm install -g pm2
    
    if [ $? -eq 0 ]; then
        echo "✅ PM2 installed successfully!"
    else
        echo "❌ Failed to install PM2. Please run: npm install -g pm2"
        exit 1
    fi
else
    echo "✅ PM2 is already installed"
fi

echo ""
echo "Starting services with PM2..."
echo ""

# Start services
pm2 start ecosystem.config.js

echo ""
echo "========================================"
echo "Services Status:"
echo "========================================"
pm2 status

echo ""
echo "========================================"
echo "Next Steps:"
echo "========================================"
echo "1. View logs:     pm2 logs"
echo "2. Monitor:       pm2 monit"
echo "3. Stop all:      pm2 stop all"
echo "4. Restart all:   pm2 restart all"
echo "5. Save config:   pm2 save"
echo "6. Enable auto-start: pm2 startup"
echo ""
echo "📚 Full documentation: PM2_DEPLOYMENT.md"
echo "========================================"
