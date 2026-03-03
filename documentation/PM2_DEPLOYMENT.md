# PM2 Deployment Guide

## 📋 Overview

This project uses PM2 for process management in both development and production environments. PM2 provides automatic restarts, monitoring, log management, and zero-downtime deployments.

## 🚀 Quick Start

### Install PM2 Globally

```bash
npm install -g pm2
```

### Start All Services

```bash
# Start both main server and DevTestAPI
pm2 start ecosystem.config.js

# Or start individually
pm2 start ecosystem.config.js --only mimosa-main
pm2 start ecosystem.config.js --only mimosa-devtest-api
```

### Check Status

```bash
pm2 status
pm2 list
```

### View Logs

```bash
# All logs
pm2 logs

# Specific app
pm2 logs mimosa-main
pm2 logs mimosa-devtest-api

# Clear logs
pm2 flush
```

### Stop/Restart

```bash
# Restart all
pm2 restart all

# Restart specific app
pm2 restart mimosa-main

# Stop all
pm2 stop all

# Stop specific app
pm2 stop mimosa-main

# Delete from PM2
pm2 delete mimosa-main
pm2 delete all
```

## ⚙️ Configuration

The `ecosystem.config.js` file configures two applications:

### 1. Main Server (`mimosa-main`)
- **Script**: `./index.js`
- **Port**: 3000 (configurable via .env)
- **Memory Limit**: 1GB
- **Auto-restart**: Yes
- **Daily Restart**: Midnight (aligns with daily scheduler)
- **Logs**: `./logs/pm2/`

### 2. DevTestAPI (`mimosa-devtest-api`)
- **Script**: `./devTestAPI/server.js`
- **Port**: 3001
- **Memory Limit**: 512MB
- **Auto-restart**: Yes
- **Logs**: `./logs/pm2/`

## 🔧 Environment-Specific Commands

### Development Mode

```bash
# Start in development mode
pm2 start ecosystem.config.js --env development

# Start only main server in dev mode
pm2 start ecosystem.config.js --only mimosa-main --env development
```

### Production Mode

```bash
# Start in production mode (main server only)
pm2 start ecosystem.config.js --only mimosa-main --env production

# Note: DevTestAPI is typically not needed in production
```

## 📊 Monitoring

### Real-time Monitoring

```bash
# Monitor CPU, memory, logs
pm2 monit

# Show process details
pm2 show mimosa-main
pm2 show mimosa-devtest-api

# Get process info as JSON
pm2 jlist
```

### Web Monitoring Dashboard

```bash
# Install PM2 Plus (optional - free tier available)
pm2 plus

# Or use simple web interface
pm2 web
```

## 📝 Log Management

### Log Locations

PM2 logs are stored in `./logs/pm2/`:
- `error.log` - Main server errors
- `out.log` - Main server output
- `combined.log` - Main server combined
- `devtest-error.log` - DevTestAPI errors
- `devtest-out.log` - DevTestAPI output
- `devtest-combined.log` - DevTestAPI combined

### Log Commands

```bash
# Real-time logs (all apps)
pm2 logs

# Real-time logs (specific app)
pm2 logs mimosa-main --lines 100

# No timestamps
pm2 logs --raw

# Show only errors
pm2 logs --err

# Rotate logs
pm2 install pm2-logrotate
pm2 set pm2-logrotate:max_size 10M
pm2 set pm2-logrotate:retain 7
```

## 🔄 Zero-Downtime Deployment

### Manual Deployment

```bash
# Pull latest code
git pull origin main

# Install dependencies
npm install

# Reload without downtime
pm2 reload ecosystem.config.js --env production
```

### Automatic Deployment

PM2 can deploy directly from Git:

```bash
# Setup (first time only)
pm2 deploy ecosystem.config.js production setup

# Deploy
pm2 deploy ecosystem.config.js production

# Update and restart
pm2 deploy ecosystem.config.js production update
```

## 🔐 Startup Script

### Save Current Process List

```bash
# Save current PM2 processes
pm2 save
```

### Enable Auto-Start on System Boot

```bash
# Generate startup script
pm2 startup

# This will output a command like:
# sudo env PATH=$PATH:/usr/bin pm2 startup systemd -u yourusername --hp /home/yourusername

# Run the command it provides (copy/paste it)

# Now save the process list
pm2 save
```

### Disable Auto-Start

```bash
pm2 unstartup
```

## 🛠️ Advanced Features

### Cluster Mode (Scaling)

To run multiple instances for load balancing:

```javascript
// In ecosystem.config.js
{
  name: 'mimosa-main',
  script: './index.js',
  instances: 4, // or 'max' for CPU cores
  exec_mode: 'cluster',
  // ...
}
```

Then restart:
```bash
pm2 reload ecosystem.config.js
```

### Watch Mode (Development)

Auto-restart on file changes:

```bash
pm2 start ecosystem.config.js --watch

# Or modify ecosystem.config.js:
watch: true,
ignore_watch: ['node_modules', 'logs'],
```

### Memory Monitoring & Auto-Restart

Already configured in ecosystem.config.js:
- Main server: Restarts if memory exceeds 1GB
- DevTestAPI: Restarts if memory exceeds 512MB

### Cron Restart

Main server automatically restarts daily at midnight (aligned with daily scheduler):

```javascript
cron_restart: '0 0 * * *', // Midnight daily
```

## 📱 PM2 Commands Cheat Sheet

```bash
# Start/Stop/Restart
pm2 start ecosystem.config.js
pm2 stop all
pm2 restart all
pm2 reload all
pm2 delete all

# Information
pm2 list
pm2 status
pm2 show <app-name>
pm2 describe <app-name>

# Logs
pm2 logs
pm2 logs <app-name>
pm2 flush

# Monitoring
pm2 monit
pm2 web

# Startup
pm2 startup
pm2 save
pm2 resurrect

# Updates
pm2 update
pm2 install <module>
pm2 uninstall <module>
```

## 🐛 Troubleshooting

### App Won't Start

```bash
# Check logs for errors
pm2 logs mimosa-main --err --lines 50

# Try starting in no-daemon mode for debugging
pm2 start ecosystem.config.js --no-daemon

# Check environment variables
pm2 env <id>
```

### High Memory Usage

```bash
# Monitor memory
pm2 monit

# Check process details
pm2 show mimosa-main

# Restart to clear memory
pm2 restart mimosa-main
```

### Port Already in Use

```bash
# Find process using port
netstat -ano | findstr :3000  # Windows
lsof -i :3000                 # Linux/Mac

# Stop PM2 apps
pm2 stop all
pm2 delete all
```

### Logs Not Showing

```bash
# Ensure log directory exists
mkdir -p logs/pm2

# Check PM2 log settings
pm2 show mimosa-main | grep log

# Clear and restart
pm2 flush
pm2 restart all
```

## 🔄 Update PM2

```bash
# Update PM2 to latest version
pm2 update

# Or reinstall
npm install -g pm2@latest
```

## 📦 Recommended PM2 Modules

```bash
# Log rotation
pm2 install pm2-logrotate

# Auto-pull from Git
pm2 install pm2-auto-pull

# Server monitoring
pm2 install pm2-server-monit
```

## 🎯 Production Best Practices

1. **Use Cluster Mode** for the main server (multiple instances)
2. **Enable Log Rotation** to prevent disk space issues
3. **Set Memory Limits** to prevent server crashes
4. **Configure Startup Script** for auto-start on reboot
5. **Monitor Regularly** using `pm2 monit` or PM2 Plus
6. **Save Process List** after any changes with `pm2 save`
7. **Use Environment Variables** for sensitive data (not hardcoded)
8. **Test Deployments** in development first
9. **Set Up Alerts** for crashes or high resource usage
10. **Keep PM2 Updated** for security and features

## 📊 Example Production Workflow

```bash
# 1. Pull latest code
git pull origin main

# 2. Install dependencies
npm install

# 3. Run tests (if you have them)
npm test

# 4. Reload with zero downtime
pm2 reload ecosystem.config.js --env production

# 5. Check status
pm2 status

# 6. Monitor for issues
pm2 logs mimosa-main --lines 50

# 7. Save configuration
pm2 save
```

## 🚨 Emergency Commands

```bash
# Kill all PM2 processes
pm2 kill

# Force restart everything
pm2 restart all --update-env

# Reset all counters
pm2 reset all

# Dump process list
pm2 dump

# Restore from dump
pm2 resurrect
```

## 📞 Support Resources

- PM2 Documentation: https://pm2.keymetrics.io/docs/usage/quick-start/
- PM2 GitHub: https://github.com/Unitech/pm2
- PM2 Plus Dashboard: https://app.pm2.io/

---

**Current Setup**: ✅ Both apps configured and ready for PM2 deployment
**Recommended**: Enable startup script and save process list for production
