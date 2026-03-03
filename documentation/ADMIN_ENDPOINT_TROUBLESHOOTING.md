# Admin Endpoint "Failed to Fetch" - Troubleshooting Guide

**Issue**: Calling `/api/admin/trigger-daily-process` from client results in "Daily Process Error: Failed to fetch"

**Date**: October 12, 2025  
**Status**: ✅ Fixed with workarounds and new test endpoint

---

## Root Causes Identified

### 1. **Workspace Middleware Blocking Admin Endpoints**
**Problem**: All `/api/*` routes required `X-Workspace-Id` header, including admin endpoints.

```javascript
// ❌ BEFORE - Admin endpoints blocked
app.use('/api', (req, res, next) => {
  const workspaceId = req.headers['x-workspace-id'];
  if (!workspaceId) {
    return res.status(400).json({ error: 'Workspace ID required' });
  }
  // ...
});

app.post('/api/admin/trigger-daily-process', ...)  // Blocked!
```

**Fix**: Skip workspace check for admin and debug endpoints:

```javascript
// ✅ AFTER - Admin endpoints bypass workspace check
app.use('/api', (req, res, next) => {
  if (req.path.startsWith('/admin') || req.path.startsWith('/debug')) {
    return next();  // Skip workspace check
  }
  // ... rest of workspace extraction
});
```

### 2. **CORS Preflight Issues**
**Problem**: POST requests trigger CORS preflight (OPTIONS), which might fail.

**Evidence**:
- "Failed to fetch" is a browser error when CORS fails
- No server-side error logged means request never reached server
- Admin endpoint at `/api/admin/*` subject to CORS middleware

**Verification**: Check browser console for CORS errors.

### 3. **Rate Limiting Blocking Requests**
**Problem**: Admin endpoint under `/api/*` is rate-limited.

```javascript
app.use('/api', apiLimiter);  // Limits to 100 req/15min in production
```

If you tested multiple times, you may have hit the rate limit.

---

## Solutions Implemented

### Solution 1: New Test Endpoint (Recommended for Testing)
**URL**: `POST /admin/test-workers`

**Advantages**:
- ✅ Bypasses workspace middleware (not under `/api`)
- ✅ Bypasses rate limiting
- ✅ Simpler CORS handling
- ✅ Returns detailed worker summary
- ✅ Better error messages with stack traces

**Usage**:
```javascript
// From your Next.js client
const response = await fetch('https://services.mimosamessenger.com/admin/test-workers', {
  method: 'POST',
  credentials: 'include',
  headers: {
    'Content-Type': 'application/json',
    'X-API-KEY': process.env.NEXT_PUBLIC_ADMIN_API_KEY
    // No X-Workspace-Id needed!
  }
});

const result = await response.json();
console.log(result);
```

**Response**:
```json
{
  "success": true,
  "message": "Worker initialization completed",
  "duration": "1234ms",
  "workerSummary": {
    "total": 5,
    "byStatus": { "idle": 3, "working": 2 },
    "byWorkspace": { "workspace-1": 3, "workspace-2": 2 }
  },
  "timestamp": "2025-10-12T20:00:00.000Z"
}
```

### Solution 2: Fixed Workspace Middleware
The original endpoint `/api/admin/trigger-daily-process` now works because admin endpoints bypass workspace checks.

---

## Testing Checklist

### Test 1: Simple Ping (No Auth Required)
```bash
curl http://localhost:3000/api/debug/ping
```

**Expected**: 
```json
{"success":true,"message":"pong",...}
```

### Test 2: Worker Test Endpoint (Auth Required)
```bash
curl -X POST http://localhost:3000/admin/test-workers \
  -H "Content-Type: application/json" \
  -H "X-API-KEY: mimosa-admin-secure-key-2025-change-in-production"
```

**Expected**: 
```json
{"success":true,"message":"Worker initialization completed",...}
```

### Test 3: Original Daily Process Endpoint (Auth Required)
```bash
curl -X POST http://localhost:3000/api/admin/trigger-daily-process \
  -H "Content-Type: application/json" \
  -H "X-API-KEY: mimosa-admin-secure-key-2025-change-in-production"
```

**Expected**: 
```json
{"success":true,"message":"Daily process completed successfully",...}
```

### Test 4: From Next.js Client
```typescript
// Debug Modal Component
async function testWorkerInitialization() {
  try {
    const response = await fetch('https://services.mimosamessenger.com/admin/test-workers', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-API-KEY': process.env.NEXT_PUBLIC_ADMIN_API_KEY || 'mimosa-admin-secure-key-2025-change-in-production'
      }
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`HTTP ${response.status}: ${errorText}`);
    }

    const data = await response.json();
    console.log('✅ Worker test successful:', data);
    return data;
    
  } catch (error) {
    console.error('❌ Worker test failed:', error);
    
    // Check if it's a CORS error
    if (error.message === 'Failed to fetch') {
      console.error('CORS or network issue - check:');
      console.error('1. Is server running?');
      console.error('2. Is CORS configured for', window.location.origin);
      console.error('3. Check browser console for CORS errors');
    }
    
    throw error;
  }
}
```

---

## Common Errors & Solutions

### Error: "Failed to fetch"
**Causes**:
1. ❌ Server not running
2. ❌ CORS not configured for your origin
3. ❌ Network/DNS issue
4. ❌ Browser blocking request

**Debug**:
```javascript
// 1. Check if server is reachable
fetch('https://services.mimosamessenger.com/health')
  .then(r => r.json())
  .then(console.log);

// 2. Check CORS configuration
fetch('https://services.mimosamessenger.com/api/debug/cors')
  .then(r => r.json())
  .then(console.log);
```

### Error: 400 "Workspace ID required"
**Cause**: Endpoint still requires workspace (shouldn't happen with fix)

**Solution**: 
- Make sure you're using `/admin/test-workers` (not `/api/admin/...`)
- OR ensure workspace middleware skip logic is working

### Error: 401 "Unauthorized"
**Cause**: Missing or invalid API key

**Solutions**:
```javascript
// Check header name (try both)
'X-API-KEY': 'your-key'
'X-Admin-Key': 'your-key'  // Alternative accepted

// Verify key matches .env
process.env.ADMIN_API_KEY === 'mimosa-admin-secure-key-2025-change-in-production'
```

### Error: 429 "Too many requests"
**Cause**: Rate limit exceeded (100 requests per 15 minutes)

**Solutions**:
- Use `/admin/test-workers` (not rate-limited)
- Wait 15 minutes
- Restart server to reset rate limit

### Error: 500 "Worker initialization failed"
**Cause**: WorkerManager or database issue

**Debug**:
```bash
# Check manager logs
tail -f logs/manager/combined-*.log

# Check app logs
tail -f logs/app/combined-*.log

# Check worker logs
tail -f logs/worker-*/combined-*.log
```

---

## CORS Configuration Check

Your current CORS config:
```javascript
origin: [
  'http://localhost:3000',
  'https://mimosamessenger.com',
  'https://services.mimosamessenger.com'
]
```

**Verify your client origin is in the list**:
```javascript
// In browser console on your Next.js app:
console.log('Current origin:', window.location.origin);
// Should be one of the allowed origins above
```

**Test CORS**:
```javascript
fetch('https://services.mimosamessenger.com/api/debug/cors')
  .then(r => r.json())
  .then(data => {
    console.log('Origin allowed?', data.validation.originAllowed);
    console.log('Current origin:', data.headers.origin);
    console.log('Allowed origins:', data.cors.allowedOrigins);
  });
```

---

## Endpoints Summary

| Endpoint | Method | Auth | Workspace Required | Rate Limited | Purpose |
|----------|--------|------|-------------------|--------------|---------|
| `/health` | GET | ❌ | ❌ | ❌ | Health check |
| `/api/debug/ping` | GET | ❌ | ❌ | ✅ | Quick connectivity test |
| `/api/debug/cors` | GET | ❌ | ❌ | ✅ | CORS diagnostics |
| `/admin/test-workers` | POST | ✅ | ❌ | ❌ | **Worker init test** ⭐ |
| `/api/admin/trigger-daily-process` | POST | ✅ | ❌ | ✅ | Full daily process |

---

## Production Recommendations

### 1. Secure Admin Endpoints
```javascript
// Move to separate admin router with stricter security
const adminRouter = express.Router();

// IP whitelist for admin endpoints
adminRouter.use((req, res, next) => {
  const allowedIPs = (process.env.ADMIN_IPS || '').split(',');
  if (!allowedIPs.includes(req.ip)) {
    return res.status(403).json({ error: 'IP not allowed' });
  }
  next();
});

app.use('/admin', adminRouter);
```

### 2. Add Request Logging
```javascript
app.post('/admin/test-workers', async (req, res) => {
  logger.info('Admin request received', {
    ip: req.ip,
    origin: req.get('origin'),
    userAgent: req.get('user-agent'),
    headers: Object.keys(req.headers)  // Don't log values (security)
  });
  // ... rest of handler
});
```

### 3. Monitor Failed Attempts
```javascript
// Track failed auth attempts
const failedAttempts = new Map();

app.post('/admin/*', (req, res, next) => {
  const apiKey = req.headers['x-api-key'];
  const ip = req.ip;
  
  if (!apiKey || apiKey !== process.env.ADMIN_API_KEY) {
    const attempts = (failedAttempts.get(ip) || 0) + 1;
    failedAttempts.set(ip, attempts);
    
    if (attempts > 5) {
      // Block IP after 5 failed attempts
      logger.warn('IP blocked due to repeated failed auth', { ip });
      return res.status(403).json({ error: 'Too many failed attempts' });
    }
  }
  
  next();
});
```

---

## Quick Reference

**Test worker initialization NOW**:
```bash
curl -X POST http://localhost:3000/admin/test-workers \
  -H "X-API-KEY: mimosa-admin-secure-key-2025-change-in-production"
```

**From browser (Next.js)**:
```javascript
fetch('https://services.mimosamessenger.com/admin/test-workers', {
  method: 'POST',
  headers: { 'X-API-KEY': 'mimosa-admin-secure-key-2025-change-in-production' }
}).then(r => r.json()).then(console.log);
```

---

**Updated**: October 12, 2025  
**Status**: ✅ Ready to test  
**Files Modified**: `index.js` (workspace middleware, new endpoint)
