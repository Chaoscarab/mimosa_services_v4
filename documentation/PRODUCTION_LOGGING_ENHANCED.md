# Production-Ready Nodemailer & Winston Configuration

## 🚀 Overview

Both Nodemailer and Winston configurations have been completely overhauled for production deployment with enterprise-grade features including security, monitoring, error handling, and performance optimization.

## 📧 Nodemailer Production Enhancements

### ✅ **Enhanced Security**
- **TLS 1.2+ enforcement** with strong cipher suites
- **Connection pooling** with limits (max 5 concurrent, 100 messages per connection)
- **Rate limiting** (5 messages per second with 1-second intervals)
- **SSL certificate verification** with rejectUnauthorized
- **Input validation** and sanitization for all email fields
- **Email format validation** with regex patterns

### ✅ **Production Features**
- **Connection verification** with health checks
- **Retry logic** with exponential backoff
- **Template system** for consistent error/warning alerts
- **Performance monitoring** with duration tracking
- **Comprehensive logging** of all email operations
- **Graceful connection management** with proper cleanup

### ✅ **Error Handling**
- **Connection timeout** management (60s connection, 30s greeting, 60s socket)
- **Authentication retry** with fallback mechanisms
- **Email validation** (recipients, format, length limits)
- **Attachment security** with size and type restrictions
- **Detailed error reporting** with categorized error types

### 📝 **Usage Examples**
```javascript
const { emailService } = require('./utilities/nodemailer/nodemailer');

// Send simple email
const result = await emailService.sendMail({
    from: 'system@yourdomain.com',
    to: 'admin@yourdomain.com',
    subject: 'Test Email',
    text: 'This is a test email'
});

// Send template-based error alert
await emailService.sendTemplateEmail('error-alert', {
    service: 'API Gateway',
    error: 'Database connection failed',
    timestamp: new Date().toISOString()
}, 'admin@yourdomain.com');

// Check service status
const status = emailService.getStatus();
console.log('Email service status:', status);
```

## 📊 Winston Production Enhancements

### ✅ **Advanced Logging Features**
- **Daily log rotation** with size limits (100MB per file, 30 days retention)
- **Multiple log levels** with environment-based defaults
- **Structured JSON logging** with metadata enhancement
- **Performance monitoring** with slow operation detection
- **Exception and rejection handling** with dedicated log files
- **Circular reference prevention** for email service integration

### ✅ **Email Transport Enhancements**
- **Rate limiting** (5 emails per 5-minute window)
- **Batch processing** (up to 10 errors per email with 1-minute timeout)
- **HTML email templates** with responsive design
- **Error categorization** with visual indicators
- **Environment context** (service name, hostname, PID)
- **Smart batching** (immediate send for critical errors, batching for warnings)

### ✅ **API Transport Enhancements**
- **Circuit breaker pattern** (opens after 5 failures, 1-minute timeout)
- **Exponential backoff retry** (3 retries with 2x multiplier)
- **Rate limiting** (10 requests per minute)
- **Request payload enrichment** with system metadata
- **HTTP timeout management** (10-second default)
- **Status monitoring** with failure tracking

### ✅ **Production Logging Methods**
```javascript
const { logger } = require('./utilities/winston/winston');

// Enhanced database logging
logger.logDbOperation('SELECT', 'users', true, { 
    duration: 150, 
    rowCount: 42 
});

// API call logging with metrics
logger.logApiCall('/api/users', 'GET', 200, 250, { 
    userId: 'user123',
    cached: false 
});

// Security event logging
logger.logSecurityEvent('Failed login attempt', 'warn', {
    ip: '192.168.1.100',
    userAgent: 'Mozilla/5.0...',
    attempts: 3
});

// Business event tracking
logger.logBusinessEvent('Order placed', true, {
    orderId: 'ORD-123',
    amount: 99.99,
    currency: 'USD'
});

// Performance monitoring
logger.logPerformance('PDF generation', 1500, {
    fileSize: '2.4MB',
    pages: 15
});

// System health monitoring
logger.logSystemHealth('Database', true, {
    connectionCount: 5,
    responseTime: 45
});
```

## 🔧 Environment Configuration

### Required Environment Variables
```bash
# Logging Configuration
LOG_LEVEL=info
LOG_DIR=./logs
LOG_MAX_SIZE=100m
LOG_MAX_FILES=30d
ENABLE_CONSOLE_LOGS=false
ENABLE_HTTP_LOGS=true
ENABLE_PERFORMANCE_MONITORING=true
SLOW_LOG_THRESHOLD=1000

# Email Configuration (Nodemailer)
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=your-email@gmail.com
SMTP_PASS=your-app-password

# Error Notification Emails
ERROR_EMAIL_TO=admin@yourdomain.com
ERROR_EMAIL_FROM=alerts@yourdomain.com
ERROR_EMAIL_SUBJECT=Mimosa Services - Error Alert
EMAIL_RATE_LIMIT=5
EMAIL_RATE_WINDOW=300000
EMAIL_BATCHING=true
EMAIL_BATCH_SIZE=10
EMAIL_BATCH_TIMEOUT=60000

# API Notifications
ERROR_API_ENDPOINT=https://api.yourdomain.com/errors
WARNING_API_ENDPOINT=https://api.yourdomain.com/warnings
API_NOTIFICATION_KEY=your-api-key
API_TIMEOUT=10000
API_MAX_RETRIES=3
API_RETRY_DELAY=1000
API_CIRCUIT_THRESHOLD=5
API_CIRCUIT_TIMEOUT=60000
API_RATE_LIMIT=10
API_RATE_WINDOW=60000
```

## 📁 Log File Structure
```
logs/
├── combined-2025-01-06.log       # All log levels
├── error-2025-01-06.log          # Error logs only
├── warn-2025-01-06.log           # Warning logs only
├── http-2025-01-06.log           # HTTP request logs
├── exceptions-2025-01-06.log     # Uncaught exceptions
├── rejections-2025-01-06.log     # Unhandled promise rejections
├── transport-errors.log          # Winston transport errors
├── current.log -> combined-2025-01-06.log  # Symlink to current
└── .audit.json                   # Log rotation audit file
```

## 🛡️ Security Features

### Email Security
- **Input sanitization** prevents injection attacks
- **TLS encryption** for all SMTP connections
- **Authentication validation** with secure credential handling
- **Rate limiting** prevents spam and abuse
- **Template sanitization** prevents XSS in email content

### Logging Security  
- **Sensitive data filtering** removes passwords, tokens, keys
- **User ID hashing** in production for privacy
- **Structured metadata** prevents log injection
- **Access control** through environment-based configuration
- **Audit trails** with tamper-evident log rotation

## 📈 Performance Optimizations

### Nodemailer Optimizations
- **Connection pooling** reduces SMTP handshake overhead
- **Async operations** with proper promise handling  
- **Memory management** with connection limits
- **Caching** of transporter configuration
- **Lazy loading** to prevent circular dependencies

### Winston Optimizations
- **Async logging** with non-blocking operations
- **Batch processing** reduces I/O operations
- **Performance monitoring** identifies slow operations
- **Memory-efficient** JSON formatting
- **File rotation** prevents disk space issues

## 🔍 Monitoring & Observability

### Health Check Integration
```javascript
// Get comprehensive logging statistics
const stats = logger.getStats();
console.log('Logging Statistics:', {
    totalLogs: stats.logCount,
    uptime: stats.uptime,
    level: stats.level,
    emailsSent: stats.emailTransportStatus,
    apiCircuitBreaker: stats.apiTransportStatus
});

// Email service status
const emailStatus = emailService.getStatus();
console.log('Email Service Status:', emailStatus);
```

### Error Tracking
- **Real-time error alerts** via email and API webhooks
- **Error rate monitoring** with circuit breaker protection
- **Performance degradation** detection and alerting
- **System health** reporting with component status
- **Business event** tracking for operational insights

## 🚀 Production Deployment Benefits

✅ **Reliability**: Circuit breakers, retries, and graceful degradation  
✅ **Scalability**: Connection pooling, rate limiting, and async operations  
✅ **Security**: Encryption, validation, sanitization, and audit trails  
✅ **Observability**: Comprehensive logging, metrics, and alerting  
✅ **Maintainability**: Structured logs, error categorization, and debugging info  
✅ **Performance**: Optimized I/O, batching, and resource management  

The enhanced Nodemailer and Winston configurations provide enterprise-grade logging and notification capabilities suitable for high-traffic production environments with comprehensive monitoring, security, and reliability features.