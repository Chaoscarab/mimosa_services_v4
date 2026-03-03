# 🚀 PM2 Deployment - Complete!

## ✅ What's Been Set Up

Your Mimosa services are now fully configured for **PM2 process management** with professional-grade deployment capabilities!

## 📦 Files Created

### 1. Core Configuration
- ✅ **ecosystem.config.js** - PM2 ecosystem configuration
  - 2 applications configured (main + DevTestAPI)
  - Environment-specific settings (dev/prod)
  - Auto-restart policies
  - Memory limits
  - Daily cron restart
  - Log file paths
  - Deployment strategies

### 2. Package.json Updates
- ✅ **10 new NPM scripts** added:
  ```bash
  npm run pm2:start         # Start all services
  npm run pm2:start:prod    # Start production (main only)
  npm run pm2:start:dev     # Start development (both)
  npm run pm2:stop          # Stop all
  npm run pm2:restart       # Restart all
  npm run pm2:reload        # Zero-downtime reload
  npm run pm2:logs          # View logs
  npm run pm2:monit         # Monitor dashboard
  npm run pm2:status        # Check status
  npm run pm2:delete        # Remove from PM2
  ```

### 3. Quick Start Scripts
- ✅ **start-pm2.ps1** - Windows PowerShell script
- ✅ **start-pm2.sh** - Linux/Mac bash script

### 4. Documentation (5 files)
- ✅ **PM2_DEPLOYMENT.md** - Complete deployment guide (100+ sections)
- ✅ **PM2_QUICK_START.md** - Quick reference card
- ✅ **PM2_SETUP_COMPLETE.md** - Setup summary
- ✅ **PM2_ARCHITECTURE.md** - Visual architecture diagrams
- ✅ **logs/pm2/README.md** - Log management docs

### 5. Configuration Updates
- ✅ **.gitignore** - Updated to exclude PM2 logs
- ✅ **logs/pm2/** - Directory created for PM2 logs

## 🎯 Key Features

### Application 1: Main Server (mimosa-main)
```javascript
{
  name: 'mimosa-main',
  script: './index.js',
  port: 3000,
  memory_limit: '1GB',
  auto_restart: true,
  cron_restart: '0 0 * * *',  // Midnight daily
  environments: ['development', 'production']
}
```

**Features:**
- Express API server
- Socket.IO real-time communication
- PostgreSQL database integration
- AWS S3 file uploads
- Winston logging system
- Nodemailer email service
- Daily scheduler with node-cron
- Worker management

### Application 2: DevTestAPI (mimosa-devtest-api)
```javascript
{
  name: 'mimosa-devtest-api',
  script: './devTestAPI/server.js',
  port: 3001,
  memory_limit: '512MB',
  auto_restart: true,
  environment: 'development'
}
```

**Features:**
- Mock Unipile/LinkedIn API
- Test endpoint simulation
- Error scenario testing
- Mock data generation
- File upload testing

## 🚀 Quick Start Guide

### Step 1: Install PM2
```bash
npm install -g pm2
```

### Step 2: Start Services

**Option A - Quick Start Script (Windows):**
```powershell
.\start-pm2.ps1
```

**Option B - NPM Scripts:**
```bash
# Development (both servers)
npm run pm2:start:dev

# Production (main server only)
npm run pm2:start:prod

# Default (both servers)
npm run pm2:start
```

**Option C - Direct PM2:**
```bash
# Both services
pm2 start ecosystem.config.js

# Production only
pm2 start ecosystem.config.js --env production --only mimosa-main

# Development
pm2 start ecosystem.config.js --env development
```

### Step 3: Verify Status
```bash
pm2 status
# or
npm run pm2:status
```

### Step 4: View Logs
```bash
pm2 logs
# or
npm run pm2:logs
```

### Step 5: Monitor
```bash
pm2 monit
# or
npm run pm2:monit
```

## 📊 Monitoring & Management

### Real-time Monitoring
```bash
pm2 monit              # Interactive dashboard
pm2 status             # Quick status view
pm2 show mimosa-main   # Detailed app info
```

### Log Management
```bash
pm2 logs                          # All logs in real-time
pm2 logs mimosa-main              # Specific app logs
pm2 logs --err                    # Errors only
pm2 flush                         # Clear all logs
```

### Process Control
```bash
pm2 restart all                   # Restart all apps
pm2 restart mimosa-main           # Restart specific app
pm2 reload ecosystem.config.js    # Zero-downtime reload
pm2 stop all                      # Stop all apps
pm2 delete all                    # Remove from PM2
```

## 🔄 Deployment Workflows

### Development Workflow
```bash
# 1. Start dev services
npm run pm2:start:dev

# 2. Code changes...

# 3. Restart to apply changes
npm run pm2:restart

# 4. View logs
npm run pm2:logs
```

### Production Deployment
```bash
# 1. Pull latest code
git pull origin main

# 2. Install dependencies
npm install

# 3. Zero-downtime reload
npm run pm2:reload

# 4. Verify
npm run pm2:status

# 5. Monitor
npm run pm2:monit
```

### First-Time Production Setup
```bash
# 1. Start production server
npm run pm2:start:prod

# 2. Save process list
pm2 save

# 3. Enable auto-start on boot
pm2 startup
# Run the command it provides

# 4. Verify auto-start is configured
pm2 save
```

## 🛡️ Auto-Restart Features

### Crash Recovery
- ✅ Automatic restart on application crash
- ✅ Max 10 consecutive restarts before giving up
- ✅ 10-second minimum uptime before considering stable

### Memory Protection
- ✅ Main server: Restarts if memory exceeds 1GB
- ✅ DevTestAPI: Restarts if memory exceeds 512MB

### Scheduled Restart
- ✅ Main server: Daily restart at midnight (00:00)
- ✅ Aligns with daily scheduler cron jobs
- ✅ Keeps application fresh and clears memory

## 📝 Log Files

### Location: `./logs/pm2/`

**Main Server:**
- `error.log` - Error output
- `out.log` - Standard output
- `combined.log` - Combined output

**DevTestAPI:**
- `devtest-error.log` - Error output
- `devtest-out.log` - Standard output
- `devtest-combined.log` - Combined output

### Log Features
- ✅ Timestamped entries (YYYY-MM-DD HH:mm:ss Z)
- ✅ Separate error and output streams
- ✅ Combined logs for convenience
- ✅ Automatic rotation support (install pm2-logrotate)

## 🔧 Advanced Features

### Log Rotation (Recommended for Production)
```bash
# Install log rotation module
pm2 install pm2-logrotate

# Configure
pm2 set pm2-logrotate:max_size 10M
pm2 set pm2-logrotate:retain 7
pm2 set pm2-logrotate:compress true
```

### Cluster Mode (Scaling)
```javascript
// Edit ecosystem.config.js
{
  name: 'mimosa-main',
  instances: 4,        // or 'max' for all CPU cores
  exec_mode: 'cluster', // enable cluster mode
  // ...
}
```

### Watch Mode (Development)
```bash
# Auto-restart on file changes
pm2 start ecosystem.config.js --watch

# Or edit ecosystem.config.js:
watch: true,
ignore_watch: ['node_modules', 'logs']
```

## 📋 Complete Command Reference

### Starting
```bash
pm2 start ecosystem.config.js                      # Start all
pm2 start ecosystem.config.js --only mimosa-main   # Start specific
pm2 start ecosystem.config.js --env production     # With environment
npm run pm2:start                                  # Via npm
npm run pm2:start:prod                             # Production
npm run pm2:start:dev                              # Development
```

### Stopping/Restarting
```bash
pm2 stop all                    # Stop all
pm2 stop mimosa-main            # Stop specific
pm2 restart all                 # Restart all
pm2 reload ecosystem.config.js  # Zero-downtime reload
npm run pm2:stop                # Via npm
npm run pm2:restart             # Via npm
npm run pm2:reload              # Via npm
```

### Information
```bash
pm2 status                      # Process status
pm2 list                        # List all processes
pm2 show mimosa-main            # Detailed info
pm2 describe mimosa-main        # Even more detail
npm run pm2:status              # Via npm
```

### Logging
```bash
pm2 logs                        # All logs
pm2 logs mimosa-main            # Specific app
pm2 logs --err                  # Errors only
pm2 logs --lines 100            # Last 100 lines
pm2 flush                       # Clear logs
npm run pm2:logs                # Via npm
```

### Monitoring
```bash
pm2 monit                       # Interactive monitor
pm2 web                         # Web interface
npm run pm2:monit               # Via npm
```

### Persistence
```bash
pm2 save                        # Save process list
pm2 resurrect                   # Restore saved processes
pm2 startup                     # Generate startup script
pm2 unstartup                   # Remove startup script
```

### Cleanup
```bash
pm2 delete all                  # Remove all from PM2
pm2 delete mimosa-main          # Remove specific
pm2 kill                        # Kill PM2 daemon
npm run pm2:delete              # Via npm
```

## 🎯 Production Checklist

Before deploying to production:

- [ ] PM2 installed globally (`pm2 --version`)
- [ ] Ecosystem config verified (`cat ecosystem.config.js`)
- [ ] Environment variables set (`.env` file)
- [ ] Services start successfully (`pm2 status`)
- [ ] Logs directory exists (`ls logs/pm2/`)
- [ ] Memory limits appropriate for your server
- [ ] Auto-start configured (`pm2 startup` + `pm2 save`)
- [ ] Log rotation installed (`pm2 install pm2-logrotate`)
- [ ] Monitoring set up (`pm2 monit` tested)
- [ ] Deployment process documented
- [ ] Team trained on PM2 commands

## 🐛 Troubleshooting

### Services Won't Start
```bash
# View error logs
pm2 logs --err --lines 50

# Try no-daemon mode
pm2 start ecosystem.config.js --no-daemon

# Check file exists
ls -la index.js
ls -la devTestAPI/server.js
```

### Port Already in Use
```bash
# Windows: Find what's using port
netstat -ano | findstr :3000

# Stop PM2
pm2 stop all
pm2 kill
```

### High Memory Usage
```bash
# Monitor memory
pm2 monit

# Check specific app
pm2 show mimosa-main

# Restart
pm2 restart mimosa-main
```

### Logs Not Showing
```bash
# Create log directory
mkdir -p logs/pm2

# Flush and restart
pm2 flush
pm2 restart all

# Check log paths in ecosystem.config.js
```

### PM2 Command Not Found
```bash
# Install PM2 globally
npm install -g pm2

# Verify installation
pm2 --version

# Windows: Add to PATH if needed
```

## 📚 Documentation

Your PM2 setup includes comprehensive documentation:

1. **PM2_DEPLOYMENT.md** - Complete deployment guide
   - Installation & setup
   - Configuration details
   - Monitoring & logging
   - Zero-downtime deployments
   - Troubleshooting
   - Best practices

2. **PM2_QUICK_START.md** - Quick reference
   - Common commands
   - Quick workflows
   - NPM scripts
   - Troubleshooting tips

3. **PM2_SETUP_COMPLETE.md** - Setup summary
   - What was created
   - How to use
   - Deployment workflows
   - Verification checklist

4. **PM2_ARCHITECTURE.md** - Visual diagrams
   - Process architecture
   - Deployment flows
   - Monitoring flows
   - File structure

5. **logs/pm2/README.md** - Log management
   - Log file descriptions
   - Rotation setup
   - Management commands

## 🌟 Key Benefits

✅ **Zero-Downtime Deployments** - Update without interrupting service  
✅ **Auto-Restart on Crash** - Automatic recovery from failures  
✅ **Memory Management** - Prevents server crashes from memory leaks  
✅ **Daily Restart** - Keeps services fresh (midnight restart)  
✅ **Comprehensive Logging** - Timestamped, rotatable logs  
✅ **Real-time Monitoring** - CPU, memory, and log monitoring  
✅ **Easy Management** - Simple npm scripts for all operations  
✅ **Boot Persistence** - Auto-start on system reboot  
✅ **Multiple Environments** - Dev and production configurations  
✅ **Process Isolation** - Main and DevTestAPI run independently  

## 🎉 You're Ready!

Your Mimosa services are now:
- ✅ PM2 configured and production-ready
- ✅ Set up for both development and production
- ✅ Equipped with auto-restart and monitoring
- ✅ Ready for zero-downtime deployments
- ✅ Comprehensive logging enabled
- ✅ Easy to manage with npm scripts

### Next Steps:

1. **Install PM2** (if not already):
   ```bash
   npm install -g pm2
   ```

2. **Start your services**:
   ```bash
   npm run pm2:start:dev     # Development
   # or
   npm run pm2:start:prod    # Production
   ```

3. **Enable auto-start** (production):
   ```bash
   pm2 startup
   pm2 save
   ```

4. **Install log rotation** (recommended):
   ```bash
   pm2 install pm2-logrotate
   ```

5. **Monitor your services**:
   ```bash
   pm2 monit
   ```

---

**🚀 Happy Deploying!**

For detailed information, see:
- Full guide: `PM2_DEPLOYMENT.md`
- Quick reference: `PM2_QUICK_START.md`
- Architecture: `PM2_ARCHITECTURE.md`
