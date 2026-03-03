# Debug Endpoints Documentation

## Overview
These endpoints help debug CORS, connection, and proxy configuration issues between your Next.js client and the Mimosa Services API.

---

## Endpoints

### 1. CORS Debug Endpoint
**URL:** `GET /api/debug/cors`

**Purpose:** Comprehensive CORS and connection diagnostics

**Authentication:** None required

**Response Example:**
```json
{
  "success": true,
  "timestamp": "2025-10-12T18:30:00.000Z",
  
  "server": {
    "type": "services",
    "domain": "services.mimosamessenger.com",
    "environment": "development",
    "port": 3000,
    "mimosaUrl": "https://mimosamessenger.com",
    "servicesUrl": "https://services.mimosamessenger.com"
  },
  
  "cors": {
    "allowedOrigins": [
      "http://localhost:3000",
      "https://mimosamessenger.com",
      "https://services.mimosamessenger.com"
    ],
    "allowedMethods": ["GET", "POST", "PUT", "DELETE", "OPTIONS", "PATCH"],
    "allowedHeaders": ["Content-Type", "Authorization", "X-API-KEY", "X-Workspace-Id"],
    "credentialsSupported": true
  },
  
  "request": {
    "method": "GET",
    "protocol": "https",
    "secure": true,
    "ip": "192.168.1.100",
    "ips": ["192.168.1.100"],
    "hostname": "services.mimosamessenger.com",
    "originalUrl": "/api/debug/cors",
    "baseUrl": "",
    "path": "/api/debug/cors"
  },
  
  "headers": {
    "origin": "https://mimosamessenger.com",
    "referer": "https://mimosamessenger.com/dashboard",
    "userAgent": "Mozilla/5.0...",
    "host": "services.mimosamessenger.com",
    "connection": "keep-alive",
    "xForwardedFor": "203.0.113.1",
    "xForwardedProto": "https",
    "xForwardedHost": "services.mimosamessenger.com",
    "xRealIp": "203.0.113.1",
    "xWorkspaceId": "workspace-123",
    "xApiKey": "***hidden***",
    "authorization": "***present***"
  },
  
  "trustProxy": {
    "enabled": true,
    "setting": true,
    "detectedIp": "203.0.113.1",
    "allIps": ["203.0.113.1"]
  },
  
  "validation": {
    "originPresent": true,
    "originAllowed": true,
    "isPreflightRequest": false,
    "hasCredentials": true
  },
  
  "connection": {
    "remoteAddress": "::ffff:192.168.1.1",
    "remotePort": 54321,
    "encrypted": true
  }
}
```

**Use Cases:**
- ✅ Verify CORS origins are correctly configured
- ✅ Check if trust proxy is working (important for nginx)
- ✅ Validate headers being sent from client
- ✅ Confirm origin is in allowed list
- ✅ Debug IP detection issues
- ✅ Test proxy header forwarding

---

### 2. Ping Endpoint
**URL:** `GET /api/debug/ping`

**Purpose:** Quick connectivity test

**Authentication:** None required

**Response Example:**
```json
{
  "success": true,
  "message": "pong",
  "timestamp": "2025-10-12T18:30:00.000Z",
  "server": "services",
  "origin": "https://mimosamessenger.com"
}
```

**Use Cases:**
- ✅ Quick connection test
- ✅ Verify server is responding
- ✅ Test basic CORS headers
- ✅ Confirm origin header is being sent

---

## Testing from Next.js Client

### JavaScript/TypeScript Example

```typescript
// Test CORS configuration
async function debugCORS() {
  try {
    const response = await fetch('https://services.mimosamessenger.com/api/debug/cors', {
      method: 'GET',
      credentials: 'include', // Important for CORS with credentials
      headers: {
        'Content-Type': 'application/json',
        'X-Workspace-Id': 'your-workspace-id'
      }
    });
    
    const data = await response.json();
    console.log('CORS Debug Info:', data);
    
    // Check if origin is allowed
    if (!data.validation.originAllowed) {
      console.error('❌ Origin not allowed:', data.recommendation);
    } else {
      console.log('✅ CORS configured correctly');
    }
    
    return data;
  } catch (error) {
    console.error('CORS Debug Error:', error);
  }
}

// Quick ping test
async function pingServer() {
  try {
    const response = await fetch('https://services.mimosamessenger.com/api/debug/ping', {
      credentials: 'include'
    });
    
    const data = await response.json();
    console.log('Ping response:', data);
    return data;
  } catch (error) {
    console.error('Ping failed:', error);
  }
}
```

### React Component Example

```tsx
'use client';

import { useState } from 'react';

export default function CORSDebugger() {
  const [debugInfo, setDebugInfo] = useState(null);
  const [loading, setLoading] = useState(false);

  const runDebug = async () => {
    setLoading(true);
    try {
      const response = await fetch('https://services.mimosamessenger.com/api/debug/cors', {
        credentials: 'include',
        headers: {
          'X-Workspace-Id': 'test-workspace'
        }
      });
      
      const data = await response.json();
      setDebugInfo(data);
      
      if (!data.validation.originAllowed) {
        alert(`❌ CORS Error: ${data.recommendation.message}\n\n${data.recommendation.suggestedAction}`);
      }
    } catch (error) {
      console.error('Debug failed:', error);
      alert('Failed to connect. Check console for details.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="p-4">
      <button 
        onClick={runDebug} 
        disabled={loading}
        className="px-4 py-2 bg-blue-500 text-white rounded"
      >
        {loading ? 'Testing...' : 'Test CORS Connection'}
      </button>
      
      {debugInfo && (
        <pre className="mt-4 p-4 bg-gray-100 rounded overflow-auto">
          {JSON.stringify(debugInfo, null, 2)}
        </pre>
      )}
    </div>
  );
}
```

---

## Testing with cURL

### Test CORS Debug Endpoint
```bash
curl -X GET https://services.mimosamessenger.com/api/debug/cors \
  -H "Origin: https://mimosamessenger.com" \
  -H "X-Workspace-Id: test-workspace" \
  -v
```

### Test Ping Endpoint
```bash
curl -X GET https://services.mimosamessenger.com/api/debug/ping \
  -H "Origin: https://mimosamessenger.com" \
  -v
```

### Test with Localhost (Development)
```bash
curl -X GET http://localhost:3000/api/debug/cors \
  -H "Origin: http://localhost:3000" \
  -H "X-Workspace-Id: dev-workspace"
```

---

## Common Issues & Solutions

### Issue 1: Origin Not Allowed
**Symptom:** `validation.originAllowed: false`

**Solution:** 
1. Check `.env` file: `CORS_ORIGINS` should include your client origin
2. Verify no extra spaces: `https://mimosamessenger.com` (correct) vs ` https://mimosamessenger.com` (wrong)
3. Restart server after updating `.env`

```bash
# Correct format in .env
CORS_ORIGINS=http://localhost:3000,https://mimosamessenger.com,https://services.mimosamessenger.com
```

### Issue 2: Trust Proxy Not Working
**Symptom:** `trustProxy.enabled: false` or incorrect IP detection

**Solution:**
```javascript
// In index.js, ensure this line exists:
app.set('trust proxy', true);
```

### Issue 3: Missing Origin Header
**Symptom:** `validation.originPresent: false`

**Solution:** 
Make sure your fetch request includes credentials:
```javascript
fetch(url, {
  credentials: 'include' // This ensures Origin header is sent
})
```

### Issue 4: Proxy Headers Not Forwarded
**Symptom:** `xForwardedFor: null`, `xForwardedProto: null`

**Solution:** Configure nginx to forward headers:
```nginx
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_set_header X-Real-IP $remote_addr;
proxy_set_header Host $host;
```

---

## Monitoring & Logging

All debug endpoint requests are logged with:
- IP address
- Origin header
- Referer header

Check logs at: `./logs/app/combined-YYYY-MM-DD.log`

```bash
# View recent debug requests
tail -f logs/app/combined-*.log | grep "CORS debug"
```

---

## Security Notes

⚠️ **Important:** These debug endpoints expose server configuration details.

**Recommendations:**
1. ✅ Keep enabled in development
2. ⚠️ Consider disabling in production OR
3. ✅ Add authentication in production:

```javascript
// Add authentication to debug endpoints in production
app.get('/api/debug/cors', (req, res, next) => {
  if (process.env.NODE_ENV === 'production') {
    const apiKey = req.headers['x-api-key'];
    if (apiKey !== process.env.ADMIN_API_KEY) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
  }
  next();
}, (req, res) => {
  // ... debug logic
});
```

---

## Quick Checklist

Use this checklist when debugging CORS issues:

- [ ] Server is running on correct port (3000)
- [ ] `.env` has correct `CORS_ORIGINS` (no spaces, comma-separated)
- [ ] `trust proxy` is enabled in `index.js`
- [ ] Client sends `credentials: 'include'`
- [ ] Origin header matches allowed origins exactly
- [ ] Nginx forwards proxy headers (if using reverse proxy)
- [ ] No browser extensions blocking CORS
- [ ] Check browser console for CORS errors
- [ ] Verify response includes CORS headers

---

## Related Documentation

- [CORS_CONFIGURATION.md](./CORS_CONFIGURATION.md) - CORS setup guide
- [PROXY_CONFIGURATION_FIX.md](./PROXY_CONFIGURATION_FIX.md) - Trust proxy setup
- [API_DOCUMENTATION.md](./API_DOCUMENTATION.md) - Full API reference

---

**Last Updated:** October 12, 2025  
**Version:** 1.0.0
