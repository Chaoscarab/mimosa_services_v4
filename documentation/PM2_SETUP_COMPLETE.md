# PM2 Deployment - Complete Setup Summary

## 🎉 PM2 Configuration Complete!

Your Mimosa services are now fully configured for PM2 process management with both development and production environments.

## 📦 What Was Created

### Configuration Files
1. **ecosystem.config.js** - PM2 ecosystem configuration
   - Main server configuration (mimosa-main)
   - DevTestAPI configuration (mimosa-devtest-api)
   - Environment-specific settings
   - Auto-restart and memory limits
   - Log file configurations
   - Deployment settings

2. **package.json** - Updated with PM2 scripts
   - `npm run pm2:start` - Start all services
   - `npm run pm2:start:prod` - Start production
   - `npm run pm2:start:dev` - Start development
   - `npm run pm2:stop` - Stop all
   - `npm run pm2:restart` - Restart all
   - `npm run pm2:reload` - Zero-downtime reload
   - `npm run pm2:logs` - View logs
   - `npm run pm2:monit` - Monitor dashboard
   - `npm run pm2:status` - Check status
   - `npm run pm2:delete` - Remove from PM2

3. **start-pm2.ps1** - PowerShell quick start script (Windows)
4. **start-pm2.sh** - Bash quick start script (Linux/Mac)

### Documentation
1. **PM2_DEPLOYMENT.md** - Complete deployment guide
   - Installation instructions
   - Configuration details
   - Monitoring setup
   - Log management
   - Zero-downtime deployment
   - Troubleshooting
   - Best practices

2. **PM2_QUICK_START.md** - Quick reference guide
   - Quick start commands
   - Common workflows
   - NPM scripts reference
   - Troubleshooting tips

3. **logs/pm2/README.md** - PM2 logs documentation

### Updated Files
- **.gitignore** - Excludes PM2 logs and temporary files

## 🚀 How to Use

### Option 1: Quick Start Script (Recommended for Windows)

```powershell
.\start-pm2.ps1
```

This will:
- Check if PM2 is installed (install if needed)
- Start both services
- Show status
- Display next steps

### Option 2: NPM Scripts

```bash
# Install PM2 globally first
npm install -g pm2

# Start services
npm run pm2:start

# Check status
npm run pm2:status

# View logs
npm run pm2:logs
```

### Option 3: Direct PM2 Commands

```bash
# Install PM2
npm install -g pm2

# Start both services
pm2 start ecosystem.config.js

# Production (main server only)
pm2 start ecosystem.config.js --env production --only mimosa-main

# Check status
pm2 status
```

## 📊 Service Configuration

### Main Server (mimosa-main)
```javascript
{
  name: 'mimosa-main',
  script: './index.js',
  port: 3000,
  memory_limit: '1GB',
  auto_restart: true,
  cron_restart: '0 0 * * *',  // Daily at midnight
  logs: './logs/pm2/'
}
```

### DevTestAPI (mimosa-devtest-api)
```javascript
{
  name: 'mimosa-devtest-api',
  script: './devTestAPI/server.js',
  port: 3001,
  memory_limit: '512MB',
  auto_restart: true,
  logs: './logs/pm2/devtest-*.log'
}
```

## 🔧 Environment Modes

### Development Mode
```bash
npm run pm2:start:dev
# or
pm2 start ecosystem.config.js --env development
```
Starts both servers with development settings.

### Production Mode
```bash
npm run pm2:start:prod
# or
pm2 start ecosystem.config.js --env production --only mimosa-main
```
Starts only the main server with production settings.

## 📝 Common Commands

```bash
# Start
npm run pm2:start

# Stop
npm run pm2:stop

# Restart
npm run pm2:restart

# Zero-downtime reload
npm run pm2:reload

# View logs
npm run pm2:logs

# Monitor
npm run pm2:monit

# Status
npm run pm2:status

# Delete from PM2
npm run pm2:delete
```

## 🔄 Deployment Workflow

### 1. Initial Setup
```bash
# Install PM2
npm install -g pm2

# Start services
npm run pm2:start:prod

# Save configuration
pm2 save

# Enable auto-start on boot
pm2 startup
# Run the command it provides
```

### 2. Regular Updates
```bash
# Pull latest code
git pull origin main

# Install dependencies
npm install

# Zero-downtime reload
npm run pm2:reload

# Check logs
npm run pm2:logs
```

### 3. Production Deployment
```bash
# Start production server
npm run pm2:start:prod

# Monitor
pm2 monit

# Save state
pm2 save
```

## 📊 Monitoring & Logs

### Real-time Monitoring
```bash
npm run pm2:monit
# or
pm2 monit
```

### View Logs
```bash
# All logs
npm run pm2:logs

# Specific app
pm2 logs mimosa-main
pm2 logs mimosa-devtest-api

# Error logs only
pm2 logs --err

# Clear logs
pm2 flush
```

### Log Locations
- Main server: `./logs/pm2/combined.log`
- Main errors: `./logs/pm2/error.log`
- Main output: `./logs/pm2/out.log`
- DevTestAPI: `./logs/pm2/devtest-*.log`

## 🔒 Auto-Start on Boot

```bash
# Generate startup script
pm2 startup

# This outputs a command - copy and run it
# Example: sudo env PATH=$PATH:/usr/bin pm2 startup systemd -u username

# Save current process list
pm2 save

# Now PM2 will auto-start on system reboot
```

## 🎯 Production Best Practices

1. ✅ **Use environment variables** for configuration
2. ✅ **Enable auto-start** with `pm2 startup`
3. ✅ **Save process list** with `pm2 save`
4. ✅ **Monitor regularly** with `pm2 monit`
5. ✅ **Set memory limits** to prevent crashes
6. ✅ **Use zero-downtime reloads** with `pm2 reload`
7. ✅ **Install log rotation** with `pm2 install pm2-logrotate`
8. ✅ **Keep PM2 updated** with `pm2 update`

### Optional: Log Rotation
```bash
# Install log rotation module
pm2 install pm2-logrotate

# Configure
pm2 set pm2-logrotate:max_size 10M
pm2 set pm2-logrotate:retain 7
pm2 set pm2-logrotate:compress true
```

## 🐛 Troubleshooting

### Services Won't Start
```bash
# Check logs for errors
pm2 logs --err --lines 50

# Try no-daemon mode for debugging
pm2 start ecosystem.config.js --no-daemon
```

### Port Already in Use
```bash
# Stop all PM2 processes
pm2 stop all

# Or kill all
pm2 kill

# Find what's using the port (Windows)
netstat -ano | findstr :3000
```

### High Memory Usage
```bash
# Monitor memory
pm2 monit

# Restart to clear memory
pm2 restart mimosa-main
```

### Logs Not Showing
```bash
# Ensure log directory exists
mkdir logs/pm2

# Flush and restart
pm2 flush
pm2 restart all
```

## 📚 Additional Resources

- **PM2 Documentation**: https://pm2.keymetrics.io/
- **PM2 GitHub**: https://github.com/Unitech/pm2
- **Full Deployment Guide**: See `PM2_DEPLOYMENT.md`
- **Quick Reference**: See `PM2_QUICK_START.md`

## ✅ Verification Checklist

Before deploying to production, verify:

- [ ] PM2 is installed globally (`pm2 --version`)
- [ ] Ecosystem config is correct (`ecosystem.config.js`)
- [ ] Environment variables are set (`.env` file)
- [ ] Services start successfully (`pm2 status`)
- [ ] Logs are being written (`ls -la logs/pm2/`)
- [ ] Auto-restart works (test with `pm2 restart all`)
- [ ] Memory limits are appropriate
- [ ] Startup script is configured (`pm2 startup`)
- [ ] Process list is saved (`pm2 save`)
- [ ] Monitoring is set up (`pm2 monit`)

## 🎉 You're All Set!

Your Mimosa services are now:
- ✅ Configured for PM2 process management
- ✅ Ready for development and production environments
- ✅ Set up with automatic restarts and monitoring
- ✅ Equipped with comprehensive logging
- ✅ Prepared for zero-downtime deployments

### Next Steps:
1. Install PM2: `npm install -g pm2`
2. Start services: `npm run pm2:start`
3. Enable auto-start: `pm2 startup` then `pm2 save`
4. Monitor: `pm2 monit`

**Happy deploying! 🚀**

---

**Need Help?** See `PM2_DEPLOYMENT.md` for detailed documentation.
