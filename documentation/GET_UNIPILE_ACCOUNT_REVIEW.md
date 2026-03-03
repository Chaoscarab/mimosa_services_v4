# getUnipileAccount.js - API Compliance Review

## API Endpoint
**Unipile Documentation**: https://developer.unipile.com/reference/accountscontroller_getaccountbyid

**Endpoint**: `GET /api/v1/accounts/{id}`

**Description**: Retrieve the details of a Unipile account by ID.

---

## Compliance Status: ✅ **COMPLIANT** (After fixes)

### What Was Fixed:

#### 1. ✅ Removed unnecessary `content-type` header
**Issue**: GET requests don't have a body, so `content-type` header is not needed.

```javascript
// Before:
headers: {
  accept: 'application/json', 
  'content-type': 'application/json',  // ❌ Unnecessary for GET
  'X-API-KEY': config.unipile.apiKey
}

// After:
headers: {
  accept: 'application/json',
  'X-API-KEY': config.unipile.apiKey  // ✅ Only required headers
}
```

#### 2. ✅ Added `logger` parameter
**Issue**: Function used `logger.warn` and `logger.error` but didn't accept logger as parameter.

```javascript
// Before:
const getUnipileAccount = async (account_id) => {

// After:
const getUnipileAccount = async (account_id, logger) => {
  if (!logger) {
    throw new Error('Logger is required for getUnipileAccount');
  }
```

#### 3. ✅ Added validation for required logger
**Issue**: No validation to ensure logger is provided.

**Fix**: Added early validation to throw descriptive error if logger is missing.

---

## API Requirements Checklist

### Request Requirements:
- [x] **Method**: `GET` ✅
- [x] **URL Format**: `https://{subdomain}.unipile.com:{port}/api/v1/accounts/{id}` ✅
- [x] **Path Parameter**: `id` (account_id) ✅
- [x] **Authentication**: `X-API-KEY` header ✅
- [x] **Accept Header**: `application/json` ✅

### Response Handling:
- [x] **Success (200)**: Parsed JSON response ✅
- [x] **Error Handling**: Uses `handleApiError` utility ✅
- [x] **Retry Logic**: Exponential backoff with 3 retries ✅
- [x] **Timeout Handling**: Returns error on max retries ✅

### Supported Error Responses:
According to API docs, this endpoint can return:

- ✅ **400 Bad Request**: Invalid/missing parameters
- ✅ **401 Unauthorized**: Missing/invalid credentials, expired credentials
- ✅ **404 Not Found**: Account not found
- ✅ **500 Internal Server Error**: Provider error, unexpected error
- ✅ **503 Service Unavailable**: No client session, network down
- ✅ **504 Gateway Timeout**: Request timeout

All handled by `handleApiError` utility.

---

## Usage Example

```javascript
const { getUnipileAccount } = require('./getUnipileAccount');
const logger = new AppLogger({...});

// Retrieve account details
const result = await getUnipileAccount('account_123456', logger);

if (result.error) {
  logger.error('Failed to get account:', result.error);
} else {
  logger.info('Account retrieved:', result.response);
  // result.response contains the account object
}
```

### Expected Response (200 OK):
```json
{
  "object": "Account",
  "type": "LINKEDIN",
  "id": "account_123456",
  "name": "John Doe",
  "created_at": "2025-10-12T10:00:00.000Z",
  "last_fetched_at": "2025-10-12T18:00:00.000Z",
  "current_signature": "string",
  "signatures": [...],
  "groups": [...],
  "sources": [...]
}
```

### Possible Account Types:
- `MOBILE`
- `MAIL`
- `GOOGLE`
- `ICLOUD`
- `OUTLOOK`
- `GOOGLE_CALENDAR`
- `WHATSAPP`
- `LINKEDIN` ⭐ (Most relevant for your use case)
- `SLACK`
- `TWITTER`
- `EXCHANGE`
- `TELEGRAM`
- `INSTAGRAM`
- `MESSENGER`

---

## Configuration Requirements

Ensure your `.env` or config file has:

```env
# Production
UNIPILE_DNS=api1.unipile.com:13111  # Your Unipile subdomain + port
UNIPILE_API_KEY=your_api_key_here

# Development (if using test URL)
# Set in config.dev.testURL.Unipile
```

---

## Integration Notes

### When to Use This Endpoint:
1. ✅ Verify account connection status
2. ✅ Get account metadata (name, type, creation date)
3. ✅ Check last sync/fetch time
4. ✅ Retrieve account signatures
5. ✅ Get associated groups and sources

### When NOT to Use:
- ❌ Listing all accounts → Use `GET /api/v1/accounts` instead
- ❌ Creating new account → Use `POST /api/v1/accounts` instead
- ❌ Reconnecting account → Use `POST /api/v1/accounts/{id}/reconnect` instead

---

## Testing

### Test with cURL:
```bash
curl --request GET \
  --url https://api1.unipile.com:13111/api/v1/accounts/account_123456 \
  --header 'accept: application/json' \
  --header 'X-API-KEY: your_api_key_here'
```

### Test in Code:
```javascript
// In your worker class
async function testGetAccount() {
  try {
    const result = await getUnipileAccount(
      'account_123456',  // Replace with actual account ID
      this.logger
    );
    
    if (result.error) {
      this.logger.error('Test failed:', result.error);
      return false;
    }
    
    this.logger.info('Test passed! Account details:', result.response);
    return true;
  } catch (error) {
    this.logger.error('Test threw error:', error);
    return false;
  }
}
```

---

## Changes Summary

| Issue | Status | Fix |
|-------|--------|-----|
| Unnecessary content-type header | ✅ Fixed | Removed from GET request |
| Missing logger parameter | ✅ Fixed | Added as required parameter |
| No logger validation | ✅ Fixed | Added validation with descriptive error |
| API endpoint format | ✅ Correct | Matches Unipile docs |
| Authentication header | ✅ Correct | X-API-KEY properly set |
| Retry logic | ✅ Correct | Exponential backoff implemented |
| Error handling | ✅ Correct | Uses handleApiError utility |

---

**Status**: ✅ **Ready for Production**  
**Last Updated**: October 12, 2025  
**API Version**: v1  
**Tested**: Syntax valid ✅
