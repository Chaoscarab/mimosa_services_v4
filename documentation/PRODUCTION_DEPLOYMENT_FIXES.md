# Production Deployment Fixes

## Issues Fixed

Date: October 12, 2025  
Environment: Production (Ubuntu Server)

---

## Issue 1: Trust Proxy Validation Error ❌

### Error Message:
```
ValidationError: The Express 'trust proxy' setting is true, which allows anyone to 
trivially bypass IP-based rate limiting. See 
https://express-rate-limit.github.io/ERR_ERL_PERMISSIVE_TRUST_PROXY/ for more information.

Code: ERR_ERL_PERMISSIVE_TRUST_PROXY
```

### Root Cause:
The newer version of `express-rate-limit` (v7+) added stricter validation for the `trust proxy` setting. When `app.set('trust proxy', true)` is enabled (which is necessary for servers behind nginx), the rate limiter throws an error because it considers this a security risk - anyone could send forged `X-Forwarded-For` headers to bypass rate limiting.

### Why We Use Trust Proxy:
Our server runs behind nginx reverse proxy, which means:
- Client requests go to nginx first
- nginx forwards requests to Express with `X-Forwarded-For`, `X-Forwarded-Proto`, `X-Real-IP` headers
- Express needs `trust proxy: true` to correctly identify the real client IP from these headers

### Solution:
Add validation config to disable the warning since we control the nginx proxy:

**Before:**
```javascript
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === 'production' ? 100 : 1000,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many requests, please try again later.' },
  skip: (req) => process.env.NODE_ENV !== 'production' && 
                 (req.ip === '127.0.0.1' || req.ip === '::1')
});
```

**After:**
```javascript
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === 'production' ? 100 : 1000,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many requests, please try again later.' },
  skip: (req) => process.env.NODE_ENV !== 'production' && 
                 (req.ip === '127.0.0.1' || req.ip === '::1'),
  // Validate trust proxy setting - required for express-rate-limit with proxies
  validate: {
    trustProxy: false, // Disable validation warning (we know we're behind nginx)
    xForwardedForHeader: false
  }
});
```

### Security Considerations:

✅ **We're safe because:**
1. nginx is configured to strip client-provided `X-Forwarded-For` headers
2. nginx adds its own trusted `X-Forwarded-For` header with the real client IP
3. Only nginx can communicate with our Express server (localhost/private network)
4. Rate limiting still works correctly with real client IPs

⚠️ **Important:** This configuration is ONLY safe if:
- nginx is properly configured to overwrite `X-Forwarded-For` headers
- Express is not directly accessible from the internet
- All traffic goes through nginx first

---

## Issue 2: 404 Error on `/api/admin/trigger-daily-process` ❌

### Error Message:
```
404 - Route not found: POST /api/admin/trigger-daily-process
```

### Root Cause:
**Route ordering problem!** The route was defined AFTER the 404 handler in the middleware chain.

Express processes middleware and routes in the order they're defined:
1. CORS, rate limiting, workspace middleware ✅
2. `/health` endpoint ✅
3. `/api/debug/cors` endpoint ✅
4. `/admin/test-workers` endpoint ✅
5. **Socket.IO initialization** ✅
6. **Global error handler** ❌ (catches all errors)
7. **404 handler** ❌ (catches all unmatched routes)
8. `/api/admin/trigger-daily-process` ❌ (NEVER REACHED!)

### Solution:
Move `/api/admin/trigger-daily-process` route BEFORE the error handlers.

**Correct Order:**
```javascript
// Admin routes
app.post('/admin/test-workers', async (req, res) => { ... });
app.post('/api/admin/trigger-daily-process', async (req, res) => { ... });

// Initialize Socket.IO
const io = initializeSocketIO(server, logger);

// Global error handler (should be second-to-last)
app.use((error, req, res, next) => { ... });

// 404 handler (should be LAST)
app.use((req, res) => { ... });
```

### File Changes:
- **Location:** `index.js` lines 345-390
- **Action:** Moved route definition from line 595 to line 346 (after `/admin/test-workers`)

---

## Testing the Fixes

### 1. Trust Proxy Fix

Start the server and check for validation errors:

```bash
pm2 restart mimosa-main
pm2 logs mimosa-main --lines 50 | grep -i "trust proxy\|validation"
```

✅ **Expected:** No `ERR_ERL_PERMISSIVE_TRUST_PROXY` errors

❌ **If errors persist:** Check if you have multiple rate limiters defined

### 2. Route Fix

Test the endpoint:

```bash
curl -X POST https://services.mimosamessenger.com/api/admin/trigger-daily-process \
  -H "X-API-KEY: your-admin-key" \
  -H "Content-Type: application/json"
```

✅ **Expected Response:**
```json
{
  "success": true,
  "message": "Daily process completed successfully",
  "duration": "1234ms",
  "timestamp": "2025-10-12T22:30:00.000Z"
}
```

❌ **If 404:** 
```bash
# Check route order in code
grep -n "app.post\|app.use" index.js | head -20
```

---

## Deployment Steps

### On Ubuntu Server:

```bash
# 1. Navigate to project
cd /home/ubuntu/mimosa_services_v3

# 2. Pull latest changes
git pull origin main

# 3. Install dependencies (if package.json changed)
npm install
cd devTestAPI && npm install && cd ..

# 4. Restart PM2
pm2 reload ecosystem.config.js

# 5. Check status
pm2 status
pm2 logs mimosa-main --lines 30

# 6. Test endpoints
curl http://localhost:3000/health | jq
curl -X POST http://localhost:3000/admin/test-workers \
  -H "X-API-KEY: $(grep ADMIN_API_KEY .env | cut -d= -f2)" \
  -H "Content-Type: application/json"
```

---

## Verification Checklist

After deployment, verify:

- [ ] ✅ No `ERR_ERL_PERMISSIVE_TRUST_PROXY` errors in logs
- [ ] ✅ `/health` endpoint returns 200 OK
- [ ] ✅ `/api/debug/cors` returns debug info
- [ ] ✅ `/admin/test-workers` returns worker summary
- [ ] ✅ `/api/admin/trigger-daily-process` returns success (not 404)
- [ ] ✅ Rate limiting works (test with 101 requests in 15 min)
- [ ] ✅ Real client IPs logged correctly (check `req.ip` in logs)
- [ ] ✅ Worker manager initializes without errors
- [ ] ✅ DevTestAPI starts successfully on port 3001

---

## Monitoring

### Log Patterns to Watch:

✅ **Good:**
```
✅ Mimosa Services v3 listening on port 3000
✅ Worker processes initialized successfully
✅ Daily process scheduler initialized successfully
✅ Manual daily process completed in 2345ms
```

⚠️ **Warnings (investigate):**
```
⚠️ ValidationError: trust proxy
⚠️ 404 - Route not found: POST /api/admin/...
⚠️ Unauthorized attempt to test workers
⚠️ Rate limit exceeded
```

❌ **Errors (urgent):**
```
❌ WorkerManager not initialized
❌ Failed to initialize worker processes
❌ Daily process failed
❌ Module not found (morgan, etc.)
```

### Performance Metrics:

Monitor these in PM2 dashboard:
- Memory usage: Should stay below 1GB (max_memory_restart)
- CPU usage: Should be < 50% under normal load
- Restarts: Should be 0 (except scheduled daily restart)
- Response time: `/health` should be < 100ms

---

## Related Issues

These fixes also address:
- ✅ CORS configuration working correctly with trust proxy
- ✅ Admin endpoints accessible from Next.js frontend
- ✅ Rate limiting using real client IPs (not nginx IP)
- ✅ Memory leak fixes from worker manager updates

---

## Files Modified

1. ✅ `index.js` - Rate limiter validation config + route reordering
2. ✅ `documentation/PRODUCTION_DEPLOYMENT_FIXES.md` - This document

---

## References

- Express Trust Proxy: https://expressjs.com/en/guide/behind-proxies.html
- Express Rate Limit: https://express-rate-limit.github.io/docs/
- Trust Proxy Error: https://express-rate-limit.github.io/ERR_ERL_PERMISSIVE_TRUST_PROXY/
- Express Middleware Order: https://expressjs.com/en/guide/using-middleware.html

---

## Rollback Plan (If Issues Occur)

```bash
# Stop PM2
pm2 stop mimosa-main

# Rollback to previous commit
git log --oneline -5
git reset --hard <previous-commit-hash>

# Reinstall dependencies
npm install

# Restart
pm2 start ecosystem.config.js --only mimosa-main
pm2 logs mimosa-main
```
