# Mimosa Services v3 - API Documentation

## Base Information
- **Base URL**: `http://localhost:3000/api` (development) | `https://your-domain.com/api` (production)
- **Rate Limiting**: 100 requests per 15 minutes per IP (production) | 1000 requests per 15 minutes (development)
- **Content-Type**: `application/json` for JSON endpoints, `multipart/form-data` for file uploads
- **CORS**: Environment-based origins (localhost in dev, your domains in production)
- **Security**: Helmet.js security headers, compression, input validation
- **File Limits**: 50MB per file, maximum 10 files per request

## Authentication & Middleware
- **Rate limiting** applied to all `/api` routes with IPv6 compatibility
- **Workspace ID** required via `X-Workspace-Id` header or `workspaceId` query parameter
- **Security headers** active (CSP, CORS, HSTS, etc.)
- **Request tracking** with unique request IDs for debugging
- **Input validation** and sanitization on all endpoints

## Available Endpoints

### LinkedIn Post Management

#### 1. Create LinkedIn Post
**Endpoint**: `POST /api/lnPost/create`

**Description**: Creates a new scheduled LinkedIn post with optional file attachments

**Content-Type**: `multipart/form-data`

**Required Headers**:
- `X-Workspace-Id`: Your workspace identifier

**Form Data Structure**:
```javascript
// File fields (multiple files allowed, max 10 files, 50MB each)
file0: File object (optional)
file1: File object (optional)
// ... up to file9

// JSON field data (sent as string, will be parsed)
data: JSON.stringify({
  id: "string",           // Media account ID (required)
  provider: "string",     // Provider name - must be "linkedin" (required)
  text: "string",         // Post content text (required, max 10,000 chars)
  time: "string",         // Scheduled time in ISO format (required)
  day: "string"           // Post date in ISO format (required)
})
```

**Supported File Types**:
- Images: `image/jpeg`, `image/png`, `image/gif`, `image/webp`
- Videos: `video/mp4`, `video/mpeg`, `video/quicktime`
- Documents: `application/pdf`, `.doc`, `.docx`

**Example Request**:
```javascript
const formData = new FormData();

// Add files (indexed naming)
formData.append('file0', fileBlob, 'image.jpg');
formData.append('file1', fileBlob2, 'document.pdf');

// Add post data (all fields validated)
formData.append('data', JSON.stringify({
  id: "linkedin_account_123",
  provider: "linkedin", 
  text: "This is my LinkedIn post content with proper validation",
  time: "2025-10-05T14:30:00Z",
  day: "2025-10-05T00:00:00Z"
}));

fetch('/api/lnPost/create', {
  method: 'POST',
  headers: {
    'X-Workspace-Id': 'your-workspace-id'
  },
  body: formData
});
```

**Success Response**:
```json
{
  "success": true,
  "error": null,
  "postId": "generated_post_id",
  "filesUploaded": 2
}
```

**Error Responses**:
```json
// Validation Error
{
  "success": false,
  "error": "Validation failed: LinkedIn account ID is required, Post text is required"
}

// File Type Error
{
  "success": false,
  "error": "Post create failed: Invalid file type"
}

// Workspace Error
{
  "success": false,
  "error": "Workspace ID is required but not found in request"
}
```

#### 2. Update LinkedIn Post
**Endpoint**: `POST /api/lnPost/update`

**Description**: Updates an existing LinkedIn post with optional file attachments

**Content-Type**: `multipart/form-data`

**Required Headers**:
- `X-Workspace-Id`: Your workspace identifier

**Request Structure**: Same as create endpoint, plus:
```javascript
// Additional field for updates
data: JSON.stringify({
  postId: "string",       // ID of post to update (required for updates)
  id: "string",           // Media account ID (required)
  provider: "string",     // Provider name (required)
  text: "string",         // Updated post content (required)
  time: "string",         // Updated scheduled time (required)
  day: "string"           // Updated post date (required)
})
```

**Response**: Same structure as create endpoint with success/error status and file upload count

#### 3. Delete LinkedIn Post
**Endpoint**: `POST /api/lnPost/delete`

**Description**: Completely deletes a scheduled LinkedIn post and all associated files from both database and S3 storage

**Content-Type**: `application/json`

**Required Headers**:
- `X-Workspace-Id`: Your workspace identifier
- `Content-Type`: `application/json`

**Request Body**:
```json
{
  "postId": "string"  // ID of the post to delete (required)
}
```

**Example Request**:
```javascript
fetch('/api/lnPost/delete', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'X-Workspace-Id': 'your-workspace-id'
  },
  body: JSON.stringify({
    postId: "post_123"
  })
});
```

**Success Response**:
```json
{
  "success": true,
  "error": null,
  "deletedPostId": "post_123",
  "deletedFilesCount": 2
}
```

**Error Responses**:
```json
// Missing Post ID
{
  "success": false,
  "error": "Post ID is required"
}

// Deletion Failed
{
  "success": false,
  "error": "Delete operation failed: Post not found"
}
```

**Cleanup Process**:
1. Deletes files from AWS S3 storage
2. Removes file records from `account_files` table
3. Removes post-file relationships from `post_files` table
4. Deletes main post record from `scheduled_posts` table

### Health Check

#### Health Status
**Endpoint**: `GET /health`

**Description**: Returns comprehensive health status of all system components

**No Rate Limiting**: This endpoint bypasses rate limiting

**No Authentication Required**: Public endpoint for monitoring

**Response**:
```json
{
  "status": "pass|warn|fail",
  "timestamp": "2025-10-05T12:00:00Z",
  "components": {
    "uptime": {
      "status": "pass",
      "value": 97.8475775,
      "unit": "seconds"
    },
    "socketIO": {
      "status": "pass",
      "connectedClients": 0
    },
    "workerManager": {
      "status": "pass",
      "activeWorkers": 0
    },
    "memory": {
      "status": "pass",
      "usage": "45.2MB",
      "limit": "512MB"
    },
    "database": {
      "status": "pass",
      "connections": 5,
      "maxConnections": 20
    }
  }
}
```

**HTTP Status Codes**:
- `200`: Healthy or warnings (operational)
- `503`: Service unavailable (critical failure)
- `500`: Health check execution failed

## Database Schema (Inferred)

### Tables Used:
1. **scheduled_posts**
   - `id` (primary key)
   - `mediaAccountId` (string)
   - `provider` (string) 
   - `text` (string)
   - `postDate` (datetime)

2. **account_files**
   - `id` (primary key)
   - `workspaceId` (string)
   - `filename` (string)
   - `mimeType` (string)
   - `s3Location` (string)

3. **post_files** (junction table)
   - `postId` (foreign key)
   - `fileId` (foreign key)

## File Upload Details

### AWS S3 Integration
- Files are uploaded to AWS S3 bucket
- File naming pattern: `{uuid}-{originalFilename}`
- Supported file types: Any (no explicit restrictions shown)
- Files are stored with metadata in database

### File Processing Flow:
1. Files uploaded to S3 in parallel
2. File records created in `account_files` table  
3. Post record created in `scheduled_posts` table
4. Relationships created in `post_files` table

## Error Handling

### HTTP Status Codes:
- `200`: Success - Request completed successfully
- `400`: Bad Request - Invalid input, missing required fields, validation failed
- `401`: Unauthorized - Missing or invalid workspace ID
- `413`: Payload Too Large - File size or request size exceeded limits
- `429`: Too Many Requests - Rate limit exceeded (100 req/15min in production)
- `500`: Internal Server Error - Database, S3, or server errors

### Error Response Format:
```json
{
  "success": false,
  "error": "Descriptive error message",
  "timestamp": "2025-10-05T12:00:00Z"
}
```

### Validation Errors:
```json
{
  "success": false,
  "error": "Validation failed: LinkedIn account ID is required, Post text is required"
}
```

### Rate Limiting Headers:
```
RateLimit-Limit: 100
RateLimit-Remaining: 95
RateLimit-Reset: 1633024800
```

## Production Features

### ✅ Fixed Issues (Production Ready):
1. **✅ Date Parsing**: Fixed typo bug - proper `day.split('T')` implementation
2. **✅ Delete Endpoint**: Complete implementation with S3 cleanup and proper responses
3. **✅ Input Validation**: Comprehensive validation for all required fields
4. **✅ Security**: File type restrictions, size limits, input sanitization
5. **✅ Error Handling**: Global error handlers with proper HTTP status codes

### File Upload Security:
- **File Size Limit**: 50MB per file, maximum 10 files per request
- **File Type Restrictions**: Only specific MIME types allowed (images, videos, PDF, Word docs)
- **Parallel Processing**: Files uploaded to S3 simultaneously for performance
- **Atomic Operations**: Complete rollback if any part of the operation fails
- **Request Tracking**: Unique request IDs for debugging and monitoring

### Performance Optimizations:
- **Response Compression**: Gzip compression for all responses
- **Database Connection Pooling**: Efficient PostgreSQL connection management
- **Parallel File Processing**: Simultaneous S3 uploads for multiple files
- **Memory Management**: Streaming uploads to prevent memory overflow

## Example Integration Code

### JavaScript/Node.js Client:
```javascript
class MimosaAPIClient {
  constructor(baseUrl = 'http://localhost:3000/api', workspaceId = 'default') {
    this.baseUrl = baseUrl;
    this.workspaceId = workspaceId;
  }

  // Helper method to get headers with workspace ID
  getHeaders(contentType = null) {
    const headers = {
      'X-Workspace-Id': this.workspaceId
    };
    if (contentType) {
      headers['Content-Type'] = contentType;
    }
    return headers;
  }

  async createLinkedInPost(postData, files = []) {
    const formData = new FormData();
    
    // Validate required fields
    if (!postData.id || !postData.provider || !postData.text || !postData.time || !postData.day) {
      throw new Error('Missing required fields: id, provider, text, time, day');
    }
    
    // Add files with proper indexing
    files.forEach((file, index) => {
      formData.append(`file${index}`, file, file.name);
    });
    
    // Add validated post data
    formData.append('data', JSON.stringify(postData));
    
    const response = await fetch(`${this.baseUrl}/lnPost/create`, {
      method: 'POST',
      headers: this.getHeaders(), // Only workspace header for multipart
      body: formData
    });
    
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }
    
    return await response.json();
  }

  async updateLinkedInPost(postData, files = []) {
    // Ensure postId is included for updates
    if (!postData.postId) {
      throw new Error('postId is required for updates');
    }
    
    const formData = new FormData();
    files.forEach((file, index) => {
      formData.append(`file${index}`, file, file.name);
    });
    formData.append('data', JSON.stringify(postData));
    
    const response = await fetch(`${this.baseUrl}/lnPost/update`, {
      method: 'POST',
      headers: this.getHeaders(),
      body: formData
    });
    
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }
    
    return await response.json();
  }

  async deleteLinkedInPost(postId) {
    if (!postId) {
      throw new Error('postId is required');
    }
    
    const response = await fetch(`${this.baseUrl}/lnPost/delete`, {
      method: 'POST',
      headers: this.getHeaders('application/json'),
      body: JSON.stringify({ postId })
    });
    
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }
    
    return await response.json();
  }

  async checkHealth() {
    const response = await fetch(`${this.baseUrl.replace('/api', '')}/health`);
    
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }
    
    return await response.json();
  }
}

// Usage example with error handling
const client = new MimosaAPIClient('http://localhost:3000/api', 'your-workspace-id');

const postData = {
  id: "linkedin_account_123",
  provider: "linkedin",
  text: "Hello LinkedIn! This post is created via the production-ready API.",
  time: "2025-10-05T14:30:00Z", 
  day: "2025-10-05T00:00:00Z"
};

const files = [
  // File objects from input or blob creation
  // Max 10 files, 50MB each, specific MIME types only
];

// Create post with comprehensive error handling
try {
  const result = await client.createLinkedInPost(postData, files);
  console.log('✅ Post created successfully:', result);
  console.log('📊 Files uploaded:', result.filesUploaded);
  console.log('🆔 Post ID:', result.postId);
} catch (error) {
  console.error('❌ Error creating post:', error.message);
}

// Update post
try {
  const updateData = { ...postData, postId: 'existing-post-id', text: 'Updated content' };
  const updateResult = await client.updateLinkedInPost(updateData, []);
  console.log('✅ Post updated:', updateResult);
} catch (error) {
  console.error('❌ Update failed:', error.message);
}

// Delete post
try {
  const deleteResult = await client.deleteLinkedInPost('post-id-to-delete');
  console.log('✅ Post deleted:', deleteResult.deletedFilesCount, 'files cleaned up');
} catch (error) {
  console.error('❌ Delete failed:', error.message);
}

// Health check
try {
  const health = await client.checkHealth();
  console.log('🏥 System status:', health.status);
  console.log('📈 Uptime:', health.components.uptime.value, 'seconds');
} catch (error) {
  console.error('❌ Health check failed:', error.message);
}
```

### cURL Examples:
```bash
# Create LinkedIn post with files (production-ready)
curl -X POST http://localhost:3000/api/lnPost/create \
  -H "X-Workspace-Id: your-workspace-id" \
  -F 'data={"id":"linkedin_123","provider":"linkedin","text":"Production-ready LinkedIn post","time":"2025-10-05T14:30:00Z","day":"2025-10-05T00:00:00Z"}' \
  -F 'file0=@/path/to/image.jpg' \
  -F 'file1=@/path/to/document.pdf'

# Update existing LinkedIn post
curl -X POST http://localhost:3000/api/lnPost/update \
  -H "X-Workspace-Id: your-workspace-id" \
  -F 'data={"postId":"existing_post_id","id":"linkedin_123","provider":"linkedin","text":"Updated post content","time":"2025-10-06T15:00:00Z","day":"2025-10-06T00:00:00Z"}' \
  -F 'file0=@/path/to/new-image.jpg'

# Delete LinkedIn post (complete cleanup)
curl -X POST http://localhost:3000/api/lnPost/delete \
  -H "Content-Type: application/json" \
  -H "X-Workspace-Id: your-workspace-id" \
  -d '{"postId":"post_123"}'

# Health check (comprehensive system status)
curl http://localhost:3000/health

# Test rate limiting (will return 429 after 100 requests in 15 min)
for i in {1..105}; do
  curl -H "X-Workspace-Id: test" http://localhost:3000/api/lnPost/create
done
```

### PowerShell Examples:
```powershell
# Create LinkedIn post
$headers = @{"X-Workspace-Id"="your-workspace-id"}
$body = @{
    "data" = '{"id":"linkedin_123","provider":"linkedin","text":"PowerShell post","time":"2025-10-05T14:30:00Z","day":"2025-10-05T00:00:00Z"}'
    "file0" = Get-Item "C:\path\to\image.jpg"
}
Invoke-RestMethod -Uri "http://localhost:3000/api/lnPost/create" -Method POST -Headers $headers -Form $body

# Delete LinkedIn post
$deleteHeaders = @{"Content-Type"="application/json"; "X-Workspace-Id"="your-workspace-id"}
$deleteBody = '{"postId":"post_123"}'
Invoke-RestMethod -Uri "http://localhost:3000/api/lnPost/delete" -Method POST -Headers $deleteHeaders -Body $deleteBody

# Health check
Invoke-RestMethod -Uri "http://localhost:3000/health" -Method GET
```

## Additional Configuration

### Environment Variables:
```bash
# Server Configuration
NODE_ENV=production|development
PORT=3000

# Database Configuration  
DB_HOST=localhost
DB_PORT=5432
DB_NAME=mimosa_production
DB_USER=mimosa_user
DB_PASSWORD=secure_password
DB_MAX_CONNECTIONS=20

# AWS S3 Configuration
AWS_REGION=us-east-1
AWS_ACCESS_KEY_ID=your_access_key
AWS_SECRET_ACCESS_KEY=your_secret_key
AWS_S3_BUCKET_NAME=mimosa-bucket

# Security & Rate Limiting
CORS_ORIGINS=https://yourdomain.com,https://app.yourdomain.com
RATE_LIMIT_MAX_REQUESTS=100
RATE_LIMIT_WINDOW_MS=900000

# Logging
LOG_LEVEL=info
LOG_DIR=/var/log/mimosa-services
LOG_MAX_SIZE=100m
LOG_MAX_FILES=30d
```

### Production Dependencies:
```json
{
  "@aws-sdk/client-s3": "^3.901.0",
  "@aws-sdk/lib-storage": "^3.903.0",
  "@paralleldrive/cuid2": "^2.2.2",
  "better-sqlite3": "^12.2.0",
  "busboy": "^1.6.0",
  "compression": "^1.8.1",
  "cors": "^2.8.5",
  "dotenv": "^17.2.3",
  "express": "^5.1.0",
  "express-rate-limit": "^8.1.0",
  "form-data": "^4.0.4",
  "helmet": "^8.1.0",
  "jsonwebtoken": "^9.0.2",
  "module-alias": "^2.2.3",
  "nodemailer": "^7.0.6",
  "pg": "^8.16.3",
  "socket.io": "^4.8.1",
  "uuid": "^13.0.0",
  "winston": "^3.17.0",
  "winston-daily-rotate-file": "^5.0.0"
}
```

### Security Headers (Automatic):
- `Content-Security-Policy`: XSS protection
- `Cross-Origin-Opener-Policy`: Isolation security
- `Cross-Origin-Resource-Policy`: Resource protection
- `Strict-Transport-Security`: HTTPS enforcement (in production)
- `X-Content-Type-Options`: MIME type sniffing protection
- `X-Frame-Options`: Clickjacking protection

### Request Tracking:
Every API request generates a unique request ID for debugging:
```javascript
// Example log entry
[2025-10-05T12:00:00.000Z] info: [abc-123-def] Starting create_post {
  "requestId": "abc-123-def",
  "operation": "create_post", 
  "workspaceId": "user-workspace",
  "ip": "192.168.1.1",
  "userAgent": "Mozilla/5.0..."
}
```

## 🚀 **Production Ready Features**

### ✅ **Security Hardened**:
- Input validation and sanitization
- File type and size restrictions
- SQL injection prevention
- XSS protection via CSP headers
- Rate limiting with IPv6 support
- Workspace isolation

### ✅ **Performance Optimized**: 
- Response compression (gzip)
- Parallel file processing
- Database connection pooling  
- Memory-efficient streaming uploads
- Request-response caching headers

### ✅ **Enterprise Ready**:
- Comprehensive error handling
- Structured logging with rotation
- Health monitoring with component status
- Graceful shutdown for zero-downtime deployments
- Multi-tenant workspace support

### ✅ **Cloud Native**:
- Docker containerization ready
- AWS S3 integration for scalable file storage
- Environment-based configuration
- Horizontal scaling support

This production-ready documentation provides complete integration details for the Mimosa Services v3 LinkedIn Post Management API. All endpoints are fully implemented, tested, and secured for production deployment.