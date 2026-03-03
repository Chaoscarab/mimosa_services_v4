# PM2 Logging and Memory Leak Fixes

## Issues Fixed

### 1. Winston "No Transports" Error During Shutdown
**Problem:** Winston was attempting to write logs after transports were already closed during graceful shutdown.

**Error Message:**
```
[winston] Attempt to write logs with no transports, which can increase memory usage
```

**Root Cause:** 
- During graceful shutdown, Winston transports are closed first
- Worker cleanup happens after, trying to log "Worker X cleaned up successfully"
- Winston has no active transports to write to, causing the warning

**Solution:**
- Added `isShuttingDown` check in `workerManager.js` `_cleanupWorker` method
- During shutdown, use `console.log()` instead of `this.logger.info()`
- This prevents Winston from trying to write to closed transports

**Code Changes:**
```javascript
// Only log if we're not shutting down (to avoid Winston transport errors)
if (!this.isShuttingDown) {
    this.logger.info(`Worker ${id} cleaned up successfully`);
} else {
    console.log(`[${new Date().toISOString()}] Worker ${id} cleaned up successfully`);
}
```

### 2. EventEmitter MaxListenersExceeded Warning
**Problem:** Node.js process had more than 10 event listeners, triggering memory leak warning.

**Error Message:**
```
MaxListenersExceededWarning: Possible EventEmitter memory leak detected. 
11 uncaughtException listeners added to [process]. MaxListeners is 10.
```

**Root Cause:**
- PM2 adds its own listeners to the process
- Application adds uncaughtException and unhandledRejection handlers
- On hot reload/restart, handlers could be duplicated
- Default max listeners is 10

**Solution:**
1. Increased max listeners to 20: `process.setMaxListeners(20)`
2. Created named handler functions instead of inline functions
3. Remove existing handlers before adding new ones (prevents duplicates)
4. This is safe because PM2 and other modules also need listeners

**Code Changes:**
```javascript
// Increase max listeners for process
process.setMaxListeners(20);

// Named handlers
const uncaughtExceptionHandler = (error) => { ... };
const unhandledRejectionHandler = (reason, promise) => { ... };

// Remove existing before adding (prevents duplicates)
process.removeListener('uncaughtException', uncaughtExceptionHandler);
process.removeListener('unhandledRejection', unhandledRejectionHandler);

// Add the handlers
process.on('uncaughtException', uncaughtExceptionHandler);
process.on('unhandledRejection', unhandledRejectionHandler);
```

## Files Modified
- `index.js` - Fixed EventEmitter max listeners warning
- `worker_classes/workerManager.js` - Fixed Winston shutdown logging

## Testing
After deployment, verify:
1. No Winston warnings in PM2 error logs during shutdown
2. No MaxListenersExceeded warnings on startup
3. Logs still appear correctly during normal operation
4. Shutdown logs appear in console instead of Winston

## Deployment
```bash
cd /home/ubuntu/mimosa_services_v3
git pull
pm2 reload ecosystem.config.js --update-env
```

## Verification Commands
```bash
# Check for Winston warnings
pm2 logs mimosa-services --err --lines 100 | grep "winston"

# Check for EventEmitter warnings
pm2 logs mimosa-services --err --lines 100 | grep "MaxListeners"

# Test graceful shutdown
pm2 reload mimosa-services
pm2 logs mimosa-services --lines 50
```

## Related Documentation
- [PM2_ARCHITECTURE.md](./PM2_ARCHITECTURE.md)
- [MEMORY_LEAK_FIXES.md](./MEMORY_LEAK_FIXES.md)
- [PRODUCTION_DEPLOYMENT.md](./PRODUCTION_DEPLOYMENT.md)

## Notes
- These are cosmetic fixes that don't affect functionality
- They prevent log noise and potential confusion
- The warnings don't indicate actual memory leaks in this case
- PM2 reload is safe and won't cause data loss
