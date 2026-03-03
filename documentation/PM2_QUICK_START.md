# PM2 Deployment - Quick Reference

## 🚀 Quick Start

### Install PM2
```bash
npm install -g pm2
```

### Start Services (Quick Method)
```bash
# Windows PowerShell
.\start-pm2.ps1

# Linux/Mac
chmod +x start-pm2.sh
./start-pm2.sh

# Or using npm scripts
npm run pm2:start
```

### Start Services (Manual Method)
```bash
# Start both services (main + devTestAPI)
pm2 start ecosystem.config.js

# Production (main server only)
pm2 start ecosystem.config.js --env production --only mimosa-main

# Development (both servers)
pm2 start ecosystem.config.js --env development
```

## 📊 Monitor & Control

```bash
# View status
pm2 status
npm run pm2:status

# View logs
pm2 logs
npm run pm2:logs

# Monitor in real-time
pm2 monit
npm run pm2:monit

# Restart services
pm2 restart all
npm run pm2:restart

# Stop services
pm2 stop all
npm run pm2:stop

# Delete from PM2
pm2 delete all
npm run pm2:delete
```

## 📝 NPM Scripts Available

```bash
npm run pm2:start          # Start both services
npm run pm2:start:prod     # Start main server (production)
npm run pm2:start:dev      # Start both services (development)
npm run pm2:stop           # Stop all services
npm run pm2:restart        # Restart all services
npm run pm2:reload         # Zero-downtime reload
npm run pm2:logs           # View logs
npm run pm2:monit          # Monitor dashboard
npm run pm2:status         # Check status
npm run pm2:delete         # Remove all from PM2
```

## 🔄 Common Workflows

### Development
```bash
# 1. Start services
npm run pm2:start:dev

# 2. Check status
npm run pm2:status

# 3. View logs
npm run pm2:logs
```

### Production
```bash
# 1. Start production server
npm run pm2:start:prod

# 2. Save configuration
pm2 save

# 3. Enable auto-start on boot
pm2 startup
# Run the command it provides

# 4. Monitor
npm run pm2:monit
```

### Deployment Update
```bash
# 1. Pull latest code
git pull

# 2. Install dependencies
npm install

# 3. Zero-downtime reload
npm run pm2:reload

# 4. Check logs
npm run pm2:logs
```

## 🏗️ Application Configuration

### Main Server (mimosa-main)
- **Port**: 3000
- **Memory Limit**: 1GB
- **Auto-restart**: Daily at midnight
- **Logs**: `./logs/pm2/`

### DevTestAPI (mimosa-devtest-api)
- **Port**: 3001
- **Memory Limit**: 512MB
- **Auto-restart**: Yes
- **Logs**: `./logs/pm2/devtest-*.log`

## 🔍 Troubleshooting

### Check if services are running
```bash
pm2 status
```

### View error logs
```bash
pm2 logs --err
```

### Restart a stuck service
```bash
pm2 restart mimosa-main
```

### Clear all logs
```bash
pm2 flush
```

### Complete reset
```bash
pm2 delete all
npm run pm2:start
```

## 📚 Full Documentation

See `PM2_DEPLOYMENT.md` for complete guide including:
- Advanced configuration
- Cluster mode setup
- Log rotation
- Monitoring setup
- Deployment strategies
- Best practices

## 🆘 Emergency Commands

```bash
# Kill all PM2 processes
pm2 kill

# Restart PM2 daemon
pm2 update

# Force restart everything
pm2 restart all --update-env
```

---

**Ready to Deploy**: ✅ PM2 configured for both development and production
