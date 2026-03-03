# Cross-Domain Configuration Guide

## 🌐 Server Architecture

Your Mimosa application runs on **two separate domains**:

1. **mimosamessenger.com** - Main application/frontend
2. **services.mimosamessenger.com** - API/backend services

## 🔧 Configuration Overview

### Environment Variables (.env)

The following environment variables control cross-domain communication:

```env
# Server Identification
SERVER_TYPE=services                           # 'services' or 'app'
SERVER_DOMAIN=services.mimosamessenger.com    # Current server's domain

# Application URLs
MIMOSA_URL=https://mimosamessenger.com        # Main app domain
SERVICES_URL=https://services.mimosamessenger.com  # Services domain

# CORS Origins (comma-separated)
CORS_ORIGINS=http://localhost:3000,https://mimosamessenger.com,https://services.mimosamessenger.com
```

## 📋 Server-Specific Configurations

### For services.mimosamessenger.com (Backend/API Server)

```env
NODE_ENV=production
PORT=3002
SERVER_TYPE=services
SERVER_DOMAIN=services.mimosamessenger.com
MIMOSA_URL=https://mimosamessenger.com
SERVICES_URL=https://services.mimosamessenger.com
CORS_ORIGINS=https://mimosamessenger.com,https://services.mimosamessenger.com
```

**This server:**
- ✅ Accepts API requests from mimosamessenger.com
- ✅ Handles database operations
- ✅ Manages file uploads to S3
- ✅ Processes worker jobs
- ✅ Runs Socket.IO server

### For mimosamessenger.com (Frontend/App Server)

```env
NODE_ENV=production
PORT=3000
SERVER_TYPE=app
SERVER_DOMAIN=mimosamessenger.com
MIMOSA_URL=https://mimosamessenger.com
SERVICES_URL=https://services.mimosamessenger.com
CORS_ORIGINS=https://mimosamessenger.com,https://services.mimosamessenger.com
```

**This server:**
- ✅ Serves the frontend application
- ✅ Makes API calls to services.mimosamessenger.com
- ✅ Connects to Socket.IO on services domain
- ✅ Handles user interface

## 🔒 CORS Configuration

### What's Been Configured

#### 1. Express CORS (index.js)
```javascript
cors({
  origin: [
    'https://mimosamessenger.com',
    'https://services.mimosamessenger.com',
    'http://localhost:3000',
    'http://localhost:3001',
    'http://localhost:3002'
  ],
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-API-KEY', 'X-Workspace-Id'],
  credentials: true
})
```

**Allows:**
- ✅ Requests from mimosamessenger.com to services.mimosamessenger.com
- ✅ Cross-domain cookie/credential sharing
- ✅ All standard HTTP methods
- ✅ Custom headers (X-Workspace-Id, X-API-KEY)

#### 2. Socket.IO CORS (socket/ioServer.js)
```javascript
cors: {
  origin: [
    'https://mimosamessenger.com',
    'https://services.mimosamessenger.com',
    'http://localhost:3000',
    'http://localhost:3001',
    'http://localhost:3002'
  ],
  methods: ["GET", "POST"],
  credentials: true,
  allowedHeaders: ["X-Workspace-Id", "Authorization", "Content-Type"]
}
```

**Allows:**
- ✅ WebSocket connections from mimosamessenger.com
- ✅ Real-time bidirectional communication
- ✅ Authenticated socket connections

#### 3. Helmet CSP (Content Security Policy)
```javascript
helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'", mimosamessenger.com, services.mimosamessenger.com],
      connectSrc: ["'self'", mimosamessenger.com, services.mimosamessenger.com],
      // ... other directives
    }
  },
  crossOriginResourcePolicy: { policy: "cross-origin" }
})
```

**Allows:**
- ✅ Loading resources from both domains
- ✅ API connections to services domain
- ✅ Cross-origin resource sharing

## 🚀 How Requests Flow

### Frontend to Backend API Call

```
┌─────────────────────────────┐
│  mimosamessenger.com        │
│  (Frontend Application)     │
└──────────────┬──────────────┘
               │
               │ HTTP Request (with credentials)
               │ Headers: X-Workspace-Id, Authorization
               │
               ▼
┌─────────────────────────────┐
│ services.mimosamessenger.com│
│  (Backend API)              │
│                             │
│  1. CORS Check ✓            │
│  2. Auth Middleware ✓       │
│  3. Process Request         │
│  4. Return JSON Response    │
└──────────────┬──────────────┘
               │
               │ JSON Response
               │ Headers: Access-Control-Allow-Origin
               │
               ▼
┌─────────────────────────────┐
│  mimosamessenger.com        │
│  (Receives & Processes)     │
└─────────────────────────────┘
```

### WebSocket Connection Flow

```
┌─────────────────────────────┐
│  mimosamessenger.com        │
│  (Browser)                  │
└──────────────┬──────────────┘
               │
               │ WebSocket Upgrade Request
               │ Origin: mimosamessenger.com
               │
               ▼
┌─────────────────────────────┐
│ services.mimosamessenger.com│
│  (Socket.IO Server)         │
│                             │
│  1. CORS Check ✓            │
│  2. Socket Auth ✓           │
│  3. Upgrade to WebSocket    │
│  4. Establish Connection    │
└──────────────┬──────────────┘
               │
               │ Bidirectional Real-time Communication
               │
               ▼
┌─────────────────────────────┐
│  mimosamessenger.com        │
│  (Connected & Listening)    │
└─────────────────────────────┘
```

## 📝 Code Examples

### Frontend (mimosamessenger.com) Making API Call

```javascript
// Fetch API with credentials
const response = await fetch('https://services.mimosamessenger.com/api/lnPost', {
  method: 'POST',
  credentials: 'include', // Important for CORS with credentials
  headers: {
    'Content-Type': 'application/json',
    'X-Workspace-Id': 'workspace-123',
    'Authorization': 'Bearer your-token'
  },
  body: JSON.stringify({ /* data */ })
});

const data = await response.json();
```

### Frontend Connecting to Socket.IO

```javascript
import io from 'socket.io-client';

const socket = io('https://services.mimosamessenger.com', {
  withCredentials: true, // Important for CORS
  extraHeaders: {
    'X-Workspace-Id': 'workspace-123'
  },
  auth: {
    token: 'your-auth-token'
  }
});

socket.on('connect', () => {
  console.log('Connected to services domain');
});
```

## 🔍 Verification on Startup

When you start the server, you'll see logs like:

```
🚀 Mimosa Services v3 listening on port 3002
📊 Environment: production
🖥️  Server Type: services
🌐 Server Domain: services.mimosamessenger.com
🔗 Health check: http://localhost:3002/health
🔒 CORS Origins Allowed:
   - https://mimosamessenger.com
   - https://services.mimosamessenger.com
   - http://localhost:3000
   - http://localhost:3001
   - http://localhost:3002
📱 Main App URL: https://mimosamessenger.com
⚙️  Services URL: https://services.mimosamessenger.com
🔄 Ready to accept requests from https://mimosamessenger.com
```

## 🐛 Troubleshooting CORS Issues

### Common Issues & Solutions

#### 1. "No 'Access-Control-Allow-Origin' header"
**Problem:** CORS origins not configured correctly

**Solution:**
```env
CORS_ORIGINS=https://mimosamessenger.com,https://services.mimosamessenger.com
```

#### 2. "Credentials flag is 'true' but allow-credentials is not"
**Problem:** Server not configured to allow credentials

**Solution:** Already fixed in config (credentials: true)

#### 3. WebSocket connection fails
**Problem:** Socket.IO CORS not matching

**Solution:** Ensure both domains are in CORS origins

#### 4. Preflight OPTIONS request failing
**Problem:** Server not handling OPTIONS method

**Solution:** Already added 'OPTIONS' to allowed methods

### Testing CORS

```bash
# Test from frontend domain
curl -H "Origin: https://mimosamessenger.com" \
     -H "Access-Control-Request-Method: POST" \
     -H "Access-Control-Request-Headers: X-Workspace-Id" \
     -X OPTIONS \
     https://services.mimosamessenger.com/api/lnPost

# Should return:
# Access-Control-Allow-Origin: https://mimosamessenger.com
# Access-Control-Allow-Credentials: true
```

## ✅ Configuration Checklist

- [x] CORS origins configured in `.env`
- [x] Express CORS middleware updated
- [x] Socket.IO CORS configured
- [x] Helmet CSP allows both domains
- [x] Credentials enabled for cookie sharing
- [x] Custom headers allowed (X-Workspace-Id, etc.)
- [x] All HTTP methods enabled
- [x] Server type and domain logged on startup
- [x] Configuration loaded from environment variables

## 🔐 Security Considerations

1. **Always use HTTPS in production** - Mixed content (HTTP/HTTPS) will be blocked
2. **Validate workspace IDs** - Server validates X-Workspace-Id header
3. **Authenticate all requests** - JWT tokens required for sensitive operations
4. **Rate limiting enabled** - Prevents abuse from any origin
5. **CSP headers configured** - Prevents XSS and injection attacks

## 📚 Related Files

- `.env` - Environment configuration
- `.config.js` - Centralized configuration parser
- `index.js` - Express server with CORS
- `socket/ioServer.js` - Socket.IO server with CORS
- `middleware/route-auth-middleware.js` - Request authentication

---

**Status:** ✅ Cross-domain configuration complete and ready for production!

Your services at **services.mimosamessenger.com** will now properly accept requests from **mimosamessenger.com**.
