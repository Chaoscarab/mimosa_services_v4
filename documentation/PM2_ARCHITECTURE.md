# PM2 Deployment Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                        PM2 Process Manager                       │
│                     (Auto-restart & Monitoring)                  │
└─────────────────────────────────────────────────────────────────┘
                              │
                ┌─────────────┴─────────────┐
                │                           │
┌───────────────▼──────────────┐  ┌────────▼────────────────────┐
│    mimosa-main               │  │  mimosa-devtest-api         │
│                              │  │                             │
│  Script: ./index.js          │  │  Script: ./devTestAPI/      │
│  Port: 3000                  │  │          server.js          │
│  Memory: 1GB limit           │  │  Port: 3001                 │
│  Restart: Daily at midnight  │  │  Memory: 512MB limit        │
│  Mode: Production/Dev        │  │  Mode: Development only     │
│                              │  │                             │
│  Features:                   │  │  Features:                  │
│  • Express API server        │  │  • Mock Unipile API         │
│  • Socket.IO integration     │  │  • Test endpoints           │
│  • PostgreSQL database       │  │  • Error simulation         │
│  • AWS S3 uploads            │  │  • Mock data generation     │
│  • Winston logging           │  │  • File upload testing      │
│  • Nodemailer emails         │  │                             │
│  • Daily scheduler (cron)    │  │                             │
│  • Worker management         │  │                             │
└──────────────┬───────────────┘  └─────────┬───────────────────┘
               │                            │
               │                            │
┌──────────────▼────────────────────────────▼───────────────────┐
│                     Log Management                            │
│                                                               │
│  ./logs/pm2/                                                  │
│  ├── error.log          (Main server errors)                  │
│  ├── out.log            (Main server output)                 │
│  ├── combined.log       (Main server combined)              │
│  ├── devtest-error.log  (DevTestAPI errors)                 │
│  ├── devtest-out.log    (DevTestAPI output)                 │
│  └── devtest-combined.log (DevTestAPI combined)             │
│                                                               │
│  Rotation: Daily (configurable with pm2-logrotate)            │
│  Format: Timestamped (YYYY-MM-DD HH:mm:ss Z)                  │
└───────────────────────────────────────────────────────────────┘
```

## Deployment Modes

### Development Mode
```
pm2 start ecosystem.config.js --env development
```
- Starts **both** services
- Main server on port 3000
- DevTestAPI on port 3001
- Development environment variables
- Enables debugging features

### Production Mode
```
pm2 start ecosystem.config.js --env production --only mimosa-main
```
- Starts **main server only**
- Production environment variables
- Optimized settings
- Daily auto-restart at midnight
- No DevTestAPI (not needed in production)

## NPM Scripts Workflow

```
┌──────────────────────────────────────────────┐
│         NPM Scripts (package.json)           │
└──────────────────────────────────────────────┘
                    │
    ┌───────────────┼───────────────┐
    │               │               │
    ▼               ▼               ▼
pm2:start      pm2:start:prod  pm2:start:dev
    │               │               │
    │               │               │
    ▼               ▼               ▼
  Both          Production      Development
Services          Mode             Mode
```

### Available Commands:
```bash
npm run pm2:start         # Start both services (default env)
npm run pm2:start:prod    # Start main server (production)
npm run pm2:start:dev     # Start both services (development)
npm run pm2:stop          # Stop all services
npm run pm2:restart       # Restart all services
npm run pm2:reload        # Zero-downtime reload
npm run pm2:logs          # View logs in real-time
npm run pm2:monit         # Open monitoring dashboard
npm run pm2:status        # Show process status
npm run pm2:delete        # Remove from PM2
```

## Auto-Restart Features

```
┌─────────────────────────────────────────────────────────┐
│              Automatic Restart Triggers                 │
└─────────────────────────────────────────────────────────┘
                         │
        ┌────────────────┼────────────────┐
        │                │                │
        ▼                ▼                ▼
   Crash/Error    Memory Exceeded   Daily Schedule
        │                │                │
        │                │                │
   Auto-restart      Auto-restart    Cron: 0 0 * * *
   (immediate)       (immediate)     (midnight daily)
        │                │                │
        └────────────────┴────────────────┘
                         │
                         ▼
              ┌──────────────────┐
              │  Service Restarted│
              └──────────────────┘
```

### Memory Limits:
- **Main Server**: 1GB (restarts if exceeded)
- **DevTestAPI**: 512MB (restarts if exceeded)

### Restart Policy:
- **Max Restarts**: 10 consecutive restarts
- **Min Uptime**: 10 seconds (before considering stable)
- **Backoff**: Exponential backoff between restarts

## Monitoring & Logging Flow

```
┌──────────────────────────────────────────────────────┐
│                 Application Events                    │
└──────────────────────────────────────────────────────┘
                        │
        ┌───────────────┼───────────────┐
        │               │               │
        ▼               ▼               ▼
   STDOUT (info)   STDERR (error)  Crashes
        │               │               │
        │               │               │
        ▼               ▼               ▼
   out.log         error.log       PM2 Restart
        │               │               │
        └───────────────┴───────────────┘
                        │
                        ▼
              ┌──────────────────┐
              │  combined.log     │
              └──────────────────┘
                        │
                        ▼
              ┌──────────────────┐
              │   pm2 logs        │
              │   pm2 monit       │
              └──────────────────┘
```

## Quick Start Commands

```bash
# Install PM2 (one time)
npm install -g pm2

# Start services
.\start-pm2.ps1              # Windows PowerShell
# or
./start-pm2.sh               # Linux/Mac
# or
npm run pm2:start            # Cross-platform

# Check status
pm2 status
npm run pm2:status

# Monitor in real-time
pm2 monit
npm run pm2:monit

# View logs
pm2 logs
npm run pm2:logs

# Restart
pm2 restart all
npm run pm2:restart

# Stop
pm2 stop all
npm run pm2:stop
```

## Production Deployment Flow

```
┌─────────────┐
│  Git Pull   │
└──────┬──────┘
       │
       ▼
┌─────────────┐
│npm install  │
└──────┬──────┘
       │
       ▼
┌─────────────┐
│pm2 reload   │  ← Zero-downtime update
└──────┬──────┘
       │
       ▼
┌─────────────┐
│ pm2 save    │  ← Save process list
└──────┬──────┘
       │
       ▼
┌─────────────┐
│pm2 startup  │  ← Enable auto-start (first time only)
└─────────────┘
```

## File Structure

```
mimosa_services_v3/
├── ecosystem.config.js          ← PM2 configuration
├── package.json                 ← Updated with PM2 scripts
├── start-pm2.ps1               ← Windows quick start
├── start-pm2.sh                ← Linux/Mac quick start
├── PM2_DEPLOYMENT.md           ← Full documentation
├── PM2_QUICK_START.md          ← Quick reference
├── PM2_SETUP_COMPLETE.md       ← Setup summary
├── PM2_ARCHITECTURE.md         ← This file
│
├── index.js                    ← Main server entry point
├── devTestAPI/
│   └── server.js              ← DevTestAPI entry point
│
└── logs/
    └── pm2/                   ← PM2 log directory
        ├── error.log
        ├── out.log
        ├── combined.log
        ├── devtest-error.log
        ├── devtest-out.log
        ├── devtest-combined.log
        └── README.md
```

## Key Benefits

✅ **Zero-Downtime Deployments**: Use `pm2 reload` for updates  
✅ **Auto-Restart**: Services restart on crash or memory limit  
✅ **Daily Restart**: Main server restarts at midnight (syncs with cron jobs)  
✅ **Log Management**: Timestamped logs with rotation support  
✅ **Monitoring**: Real-time CPU/memory/log monitoring  
✅ **Process Management**: Start/stop/restart individual services  
✅ **Boot Persistence**: Auto-start on system reboot  
✅ **Resource Limits**: Memory limits prevent server crashes  
✅ **Multiple Environments**: Dev/prod configurations  
✅ **Easy Deployment**: Simple npm scripts for all operations  

---

**Status**: ✅ PM2 fully configured and production-ready!
