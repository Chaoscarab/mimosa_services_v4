# Proxy Configuration Fix - October 8, 2025

## Issue
Server was throwing `ERR_ERL_UNEXPECTED_X_FORWARDED_FOR` errors when running behind nginx/proxy:

```
ValidationError: The 'X-Forwarded-For' header is set but the Express 'trust proxy' setting is false (default).
```

## Root Cause
- Server is running behind nginx reverse proxy
- Nginx adds `X-Forwarded-For` and `X-Forwarded-Proto` headers
- Express was not configured to trust these proxy headers
- Rate limiter couldn't properly identify client IPs

## Solution
Added `trust proxy` setting to Express configuration in `index.js`:

```javascript
// Trust proxy settings - IMPORTANT for servers behind nginx/load balancers
app.set('trust proxy', true);
```

## What This Fixes

### ✅ Rate Limiting
- Now correctly identifies real client IP addresses
- Prevents rate limit bypass
- Works with `X-Forwarded-For` header

### ✅ Security
- Proper IP logging and tracking
- Accurate client identification
- HTTPS detection via `X-Forwarded-Proto`

### ✅ Request Information
Express now correctly reads:
- `req.ip` - Real client IP (not proxy IP)
- `req.protocol` - Actual protocol (http/https)
- `req.hostname` - Original hostname
- `req.secure` - Whether request is HTTPS

## Proxy Configuration Options

### Single Proxy (Current Setup)
```javascript
app.set('trust proxy', true);
```
Use when behind **one** reverse proxy (nginx, Apache, etc.)

### Multiple Proxies
```javascript
app.set('trust proxy', 2); // Trust 2 proxies
```
Use when behind **multiple** proxies or load balancers

### Specific IP/Subnet
```javascript
app.set('trust proxy', 'loopback, 10.0.0.0/8');
```
Trust only specific proxy IP addresses

### Function-based
```javascript
app.set('trust proxy', function (ip) {
  return ip === '127.0.0.1' || ip === '::1' || ip.startsWith('10.');
});
```

## Nginx Configuration
Your nginx should be configured to pass these headers:

```nginx
location / {
    proxy_pass http://localhost:3002;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

## Testing

### Check if proxy headers are trusted:
```javascript
app.get('/debug', (req, res) => {
  res.json({
    ip: req.ip,
    ips: req.ips,
    protocol: req.protocol,
    secure: req.secure,
    hostname: req.hostname,
    headers: req.headers
  });
});
```

### Test rate limiting:
```bash
# Should now rate limit based on real client IP
for i in {1..110}; do
  curl https://services.mimosamessenger.com/api/lnPost
done
```

## Security Considerations

### ✅ Safe Setup (Current)
- Behind trusted nginx reverse proxy
- `trust proxy` set to `true`
- Rate limiting works correctly

### ⚠️ Warning
**Never** enable `trust proxy` if your app is directly exposed to the internet without a reverse proxy. Clients could spoof `X-Forwarded-For` headers to bypass rate limits.

### 🔒 Best Practice
Only trust proxies you control:
```javascript
// Trust only your nginx server
app.set('trust proxy', '10.0.0.1'); // Your nginx IP
```

## Impact on Other Features

### Rate Limiting
- ✅ Now accurately tracks client IPs
- ✅ Prevents rate limit bypass
- ✅ Works in production behind nginx

### Logging
- ✅ Winston logs show real client IPs
- ✅ Better debugging and security monitoring

### HTTPS Redirect
```javascript
// Now works correctly
app.use((req, res, next) => {
  if (!req.secure && process.env.NODE_ENV === 'production') {
    return res.redirect('https://' + req.hostname + req.url);
  }
  next();
});
```

### Session/Cookie Security
- ✅ Secure cookies work properly
- ✅ Session tracking more accurate

## Related Files Modified
- ✅ `index.js` - Added `app.set('trust proxy', true)`

## References
- [Express Trust Proxy](https://expressjs.com/en/guide/behind-proxies.html)
- [Express Rate Limit Proxy Error](https://express-rate-limit.github.io/ERR_ERL_UNEXPECTED_X_FORWARDED_FOR/)
- [Nginx Proxy Headers](https://nginx.org/en/docs/http/ngx_http_proxy_module.html)

---

**Status:** ✅ Fixed - Server now properly handles proxy headers
**Tested:** Ready for deployment behind nginx reverse proxy
