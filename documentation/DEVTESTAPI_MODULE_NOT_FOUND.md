# DevTestAPI Module Not Found - Fix Guide

## Error Description

```
Error: Cannot find module 'morgan'
Require stack:
- /home/ubuntu/mimosa_services_v3/devTestAPI/server.js
```

## Root Cause

The `devTestAPI` folder has its own `package.json` with separate dependencies:
- `express` ^5.1.0
- `morgan` ^1.10.0  ← Missing
- `multer` ^1.4.5-lts.1  ← Missing

These dependencies are NOT installed on the production server because:
1. They're in a subfolder with their own package.json
2. The root `npm install` doesn't install subfolder dependencies
3. PM2's post-deploy only runs `npm install` in the root directory

## Immediate Fix (Production Server)

SSH into your Ubuntu server and run:

```bash
# Navigate to the project directory
cd /home/ubuntu/mimosa_services_v3

# Install devTestAPI dependencies
cd devTestAPI
npm install

# Return to root and restart PM2
cd ..
pm2 reload ecosystem.config.js
```

### Verify Installation

```bash
# Check if morgan is installed
cd /home/ubuntu/mimosa_services_v3/devTestAPI
npm list morgan

# Should show:
# mimosa-dev-test-api@1.0.0
# └── morgan@1.10.1
```

### Check PM2 Status

```bash
pm2 status
pm2 logs mimosa-devtest-api --lines 50
```

You should see:
```
✅ DevTestAPI Mock Server listening on port 3001
✅ Environment: development
✅ Debug mode: true
```

---

## Permanent Fix (Automated Deployment)

Update your deployment process to install devTestAPI dependencies automatically.

### Option 1: Update ecosystem.config.js post-deploy

Modify the `post-deploy` script in `ecosystem.config.js`:

```javascript
// BEFORE:
'post-deploy': 'npm install && pm2 reload ecosystem.config.js --env production --only mimosa-main',

// AFTER:
'post-deploy': 'npm install && cd devTestAPI && npm install && cd .. && pm2 reload ecosystem.config.js --env production',
```

### Option 2: Create a deployment script

Create `deploy.sh` in project root:

```bash
#!/bin/bash

echo "Installing root dependencies..."
npm install

echo "Installing devTestAPI dependencies..."
cd devTestAPI
npm install
cd ..

echo "Reloading PM2 processes..."
pm2 reload ecosystem.config.js --env production

echo "Deployment complete!"
pm2 status
```

Make it executable:
```bash
chmod +x deploy.sh
```

Then update ecosystem.config.js:
```javascript
'post-deploy': './deploy.sh',
```

### Option 3: Use npm workspaces (Recommended)

Convert the project to use npm workspaces by updating root `package.json`:

```json
{
  "name": "mimosa-services-v3",
  "workspaces": [
    ".",
    "devTestAPI"
  ]
}
```

Then a single `npm install` in the root will install all workspace dependencies.

---

## Prevention Checklist

Before deploying to production, always check:

1. ✅ Root dependencies installed: `npm install`
2. ✅ DevTestAPI dependencies installed: `cd devTestAPI && npm install`
3. ✅ All environment variables set in `.env`
4. ✅ PM2 ecosystem.config.js updated
5. ✅ Test both servers locally:
   - Main: `http://localhost:3000/health`
   - DevTest: `http://localhost:3001/health`

---

## Testing DevTestAPI After Fix

### 1. Health Check
```bash
curl http://localhost:3001/health
```

Expected response:
```json
{
  "status": "ok",
  "service": "DevTestAPI",
  "timestamp": "2025-10-12T22:30:00.000Z",
  "port": 3001,
  "endpoints": {
    "invite": "/api/v1/users/:userId/invite",
    "searchParameters": "/api/v1/linkedin/search/parameters",
    "linkedinSearch": "/api/v1/linkedin/search",
    "posts": "/api/v1/posts"
  }
}
```

### 2. Test Authentication
```bash
curl -X POST http://localhost:3001/api/v1/users/123/invite \
  -H "X-API-KEY: test-api-key-123" \
  -H "Content-Type: application/json" \
  -d '{"email": "test@example.com"}'
```

### 3. Check Logs
```bash
pm2 logs mimosa-devtest-api --lines 100
```

---

## Common Issues

### Issue: "morgan is not defined"
**Cause:** Module installed but not found  
**Fix:** 
```bash
cd /home/ubuntu/mimosa_services_v3/devTestAPI
rm -rf node_modules package-lock.json
npm install
```

### Issue: "Permission denied"
**Cause:** npm install needs sudo  
**Fix:**
```bash
sudo chown -R $USER:$USER /home/ubuntu/mimosa_services_v3/devTestAPI
npm install
```

### Issue: DevTestAPI keeps restarting
**Cause:** Crash loop due to missing dependencies  
**Fix:**
```bash
pm2 stop mimosa-devtest-api
cd /home/ubuntu/mimosa_services_v3/devTestAPI
npm install
pm2 restart mimosa-devtest-api
pm2 logs mimosa-devtest-api --err
```

---

## Files to Check

1. `/home/ubuntu/mimosa_services_v3/devTestAPI/package.json` - Dependencies list
2. `/home/ubuntu/mimosa_services_v3/devTestAPI/node_modules/` - Should exist after npm install
3. `/home/ubuntu/mimosa_services_v3/logs/pm2/devtest-error.log` - Error logs
4. `~/.pm2/logs/mimosa-devtest-api-error.log` - PM2 logs

---

## Quick Command Reference

```bash
# Install dependencies
cd /home/ubuntu/mimosa_services_v3/devTestAPI && npm install

# Restart PM2
pm2 restart mimosa-devtest-api

# View logs
pm2 logs mimosa-devtest-api

# Stop/Start
pm2 stop mimosa-devtest-api
pm2 start ecosystem.config.js --only mimosa-devtest-api

# Full reload
pm2 reload ecosystem.config.js

# Check status
pm2 status
pm2 describe mimosa-devtest-api
```

---

## Summary

**Root Cause:** DevTestAPI dependencies not installed on production server

**Quick Fix:** `cd devTestAPI && npm install && cd .. && pm2 reload ecosystem.config.js`

**Permanent Fix:** Update deployment script to install subfolder dependencies

**Verification:** Check `pm2 logs` and test `/health` endpoint
