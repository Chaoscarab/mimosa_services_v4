const winston = require('winston');
require('winston-daily-rotate-file');
const path = require('path');
const fs = require('fs');
const os = require('os');

// Circular reference prevention - import email service lazily
let emailService = null;
const getEmailService = () => {
    if (!emailService) {
        try {
            const { emailService: service } = require('../nodemailer/nodemailer');
            emailService = service;
        } catch (error) {
            console.error('Failed to load email service:', error.message);
        }
    }
    return emailService;
};

// Production constants
const MAX_LOG_SIZE = '100m';
const MAX_FILES = '30d';
const LOG_LEVELS = {
    error: 0,
    warn: 1,
    info: 2,
    http: 3,
    verbose: 4,
    debug: 5,
    silly: 6
};

// Ensure log directory exists - returns the actual directory that will be used
function ensureLogDirectory(logDir) {
    try {
        if (!fs.existsSync(logDir)) {
            fs.mkdirSync(logDir, { recursive: true });
        }
        return logDir;
    } catch (error) {
        // Fallback to logs in current directory
        const fallbackDir = './logs';
        try {
            if (!fs.existsSync(fallbackDir)) {
                fs.mkdirSync(fallbackDir, { recursive: true });
            }
            return fallbackDir;
        } catch (fallbackError) {
            // Last resort - return current directory
            return '.';
        }
    }
}

// Production-ready fallback logger for transport errors
const transportLogger = winston.createLogger({
    level: 'info',
    format: winston.format.combine(
        winston.format.timestamp({
            format: 'YYYY-MM-DD HH:mm:ss.SSS'
        }),
        winston.format.errors({ stack: true }),
        winston.format.json()
    ),
    transports: [
        new winston.transports.File({ 
            filename: 'transport-errors.log',
            maxsize: 10485760, // 10MB
            maxFiles: 5,
            format: winston.format.combine(
                winston.format.timestamp(),
                winston.format.json()
            )
        })
    ],
    exitOnError: false
});

// Production-ready email transport with rate limiting and batching
class EmailTransport extends winston.Transport {
    constructor(opts = {}) {
        super(opts);
        this.name = 'email';
        this.level = opts.level || 'error';
        this.to = opts.to;
        this.from = opts.from;
        this.subject = opts.subject || 'Application Error Alert';
        
        // Rate limiting configuration
        this.rateLimit = opts.rateLimit || 5; // Max emails per window
        this.rateLimitWindow = opts.rateLimitWindow || 300000; // 5 minutes
        this.emailQueue = [];
        this.lastSentTime = 0;
        this.emailCount = 0;
        
        // Batching configuration
        this.enableBatching = opts.enableBatching !== false;
        this.batchSize = opts.batchSize || 10;
        this.batchTimeout = opts.batchTimeout || 60000; // 1 minute
        this.batchTimer = null;
        
        // Environment context
        this.environment = process.env.NODE_ENV || 'development';
        this.serviceName = opts.serviceName || 'Mimosa-Services-v3';
        this.hostname = os.hostname();
    }

    log(info, callback) {
        setImmediate(() => {
            try {
                // Only send emails for error level and above
                if (LOG_LEVELS[info.level] <= LOG_LEVELS.error) {
                    this.queueEmail(info);
                }
            } catch (error) {
                transportLogger.error('Email transport error:', error);
            }
        });
        callback();
    }

    queueEmail(logInfo) {
        // Check rate limiting
        const now = Date.now();
        if (now - this.lastSentTime > this.rateLimitWindow) {
            this.emailCount = 0;
        }

        if (this.emailCount >= this.rateLimit) {
            transportLogger.warn('Email rate limit exceeded, dropping email', {
                level: logInfo.level,
                message: logInfo.message.substring(0, 100)
            });
            return;
        }

        // Add to batch queue
        this.emailQueue.push({
            ...logInfo,
            queuedAt: new Date().toISOString()
        });

        // Process queue based on batching strategy
        if (this.enableBatching) {
            if (this.emailQueue.length >= this.batchSize || logInfo.level === 'error') {
                this.processBatch();
            } else if (!this.batchTimer) {
                this.batchTimer = setTimeout(() => {
                    this.processBatch();
                }, this.batchTimeout);
            }
        } else {
            this.processBatch();
        }
    }

    async processBatch() {
        if (this.emailQueue.length === 0) return;

        clearTimeout(this.batchTimer);
        this.batchTimer = null;

        const batch = [...this.emailQueue];
        this.emailQueue = [];

        try {
            const service = getEmailService();
            if (!service) {
                transportLogger.error('Email service not available');
                return;
            }

            let emailContent;
            let subject;

            if (batch.length === 1) {
                // Single error email
                const logInfo = batch[0];
                subject = `🚨 ${this.subject} - ${logInfo.level.toUpperCase()}`;
                emailContent = this.createSingleErrorEmail(logInfo);
            } else {
                // Batch error summary
                subject = `🚨 ${this.subject} - ${batch.length} Issues Detected`;
                emailContent = this.createBatchErrorEmail(batch);
            }

            const mailOptions = {
                from: this.from,
                to: this.to,
                subject: subject,
                html: emailContent,
                headers: {
                    'X-Priority': '1', // High priority
                    'X-Service': this.serviceName,
                    'X-Environment': this.environment,
                    'X-Hostname': this.hostname
                }
            };

            const result = await service.sendMail(mailOptions, {
                transport: 'winston-email',
                logLevel: batch[0]?.level,
                batchSize: batch.length
            });

            if (result.success) {
                this.emailCount++;
                this.lastSentTime = Date.now();
                transportLogger.info('Error notification email sent', {
                    messageId: result.messageId,
                    batchSize: batch.length,
                    emailCount: this.emailCount
                });
            } else {
                transportLogger.error('Failed to send error notification email', {
                    error: result.error,
                    batchSize: batch.length
                });
            }

        } catch (error) {
            transportLogger.error('Email batch processing failed:', {
                error: error.message,
                batchSize: batch.length,
                stack: error.stack
            });
        }
    }

    createSingleErrorEmail(logInfo) {
        return `
            <div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 800px; margin: 0 auto; background: #f8f9fa;">
                <div style="background: linear-gradient(135deg, #dc3545, #c82333); color: white; padding: 20px; border-radius: 8px 8px 0 0;">
                    <h2 style="margin: 0; font-size: 24px;">🚨 Error Alert</h2>
                    <p style="margin: 5px 0 0 0; opacity: 0.9;">Service: ${this.serviceName}</p>
                </div>
                
                <div style="background: white; padding: 20px; border-radius: 0 0 8px 8px; box-shadow: 0 2px 8px rgba(0,0,0,0.1);">
                    <div style="background: #f8f9fa; padding: 15px; border-radius: 6px; margin-bottom: 20px;">
                        <p style="margin: 0;"><strong>🕐 Time:</strong> ${logInfo.timestamp}</p>
                        <p style="margin: 8px 0 0 0;"><strong>🌐 Environment:</strong> ${this.environment}</p>
                        <p style="margin: 8px 0 0 0;"><strong>🖥️ Hostname:</strong> ${this.hostname}</p>
                        <p style="margin: 8px 0 0 0;"><strong>📊 Level:</strong> <span style="background: #dc3545; color: white; padding: 2px 8px; border-radius: 4px; font-size: 12px;">${logInfo.level.toUpperCase()}</span></p>
                    </div>
                    
                    <div style="margin-bottom: 20px;">
                        <h4 style="color: #495057; margin-bottom: 10px;">📝 Error Message</h4>
                        <div style="background: #fff5f5; border-left: 4px solid #dc3545; padding: 15px; border-radius: 4px;">
                            <code style="font-family: 'Courier New', monospace; color: #721c24; word-break: break-all;">${logInfo.message}</code>
                        </div>
                    </div>
                    
                    ${logInfo.stack ? `
                        <div style="margin-bottom: 20px;">
                            <h4 style="color: #495057; margin-bottom: 10px;">📋 Stack Trace</h4>
                            <pre style="background: #f8f9fa; border: 1px solid #dee2e6; padding: 15px; border-radius: 4px; overflow-x: auto; font-size: 12px; color: #495057;">${logInfo.stack}</pre>
                        </div>
                    ` : ''}
                    
                    ${Object.keys(logInfo).length > 4 ? `
                        <div style="margin-bottom: 20px;">
                            <h4 style="color: #495057; margin-bottom: 10px;">🔍 Additional Context</h4>
                            <pre style="background: #f8f9fa; border: 1px solid #dee2e6; padding: 15px; border-radius: 4px; overflow-x: auto; font-size: 12px; color: #495057;">${JSON.stringify(logInfo, ['level', 'message', 'timestamp', 'stack'], 2)}</pre>
                        </div>
                    ` : ''}
                    
                    <div style="border-top: 1px solid #dee2e6; padding-top: 15px; margin-top: 20px;">
                        <p style="color: #6c757d; font-size: 12px; margin: 0;">
                            This is an automated alert from ${this.serviceName}. 
                            Please investigate and resolve the issue promptly.
                        </p>
                    </div>
                </div>
            </div>
        `;
    }

    createBatchErrorEmail(batch) {
        const errorCount = batch.filter(log => log.level === 'error').length;
        const warnCount = batch.filter(log => log.level === 'warn').length;
        const timeRange = {
            start: batch[0]?.timestamp,
            end: batch[batch.length - 1]?.timestamp
        };

        return `
            <div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 800px; margin: 0 auto; background: #f8f9fa;">
                <div style="background: linear-gradient(135deg, #dc3545, #c82333); color: white; padding: 20px; border-radius: 8px 8px 0 0;">
                    <h2 style="margin: 0; font-size: 24px;">🚨 Multiple Issues Detected</h2>
                    <p style="margin: 5px 0 0 0; opacity: 0.9;">Service: ${this.serviceName}</p>
                </div>
                
                <div style="background: white; padding: 20px; border-radius: 0 0 8px 8px; box-shadow: 0 2px 8px rgba(0,0,0,0.1);">
                    <div style="display: flex; gap: 15px; margin-bottom: 20px;">
                        <div style="background: #dc3545; color: white; padding: 10px 15px; border-radius: 6px; text-align: center; flex: 1;">
                            <div style="font-size: 24px; font-weight: bold;">${errorCount}</div>
                            <div style="font-size: 12px;">Errors</div>
                        </div>
                        <div style="background: #fd7e14; color: white; padding: 10px 15px; border-radius: 6px; text-align: center; flex: 1;">
                            <div style="font-size: 24px; font-weight: bold;">${warnCount}</div>
                            <div style="font-size: 12px;">Warnings</div>
                        </div>
                        <div style="background: #6c757d; color: white; padding: 10px 15px; border-radius: 6px; text-align: center; flex: 1;">
                            <div style="font-size: 24px; font-weight: bold;">${batch.length}</div>
                            <div style="font-size: 12px;">Total</div>
                        </div>
                    </div>
                    
                    <div style="background: #f8f9fa; padding: 15px; border-radius: 6px; margin-bottom: 20px;">
                        <p style="margin: 0;"><strong>🕐 Time Range:</strong> ${timeRange.start} → ${timeRange.end}</p>
                        <p style="margin: 8px 0 0 0;"><strong>🌐 Environment:</strong> ${this.environment}</p>
                        <p style="margin: 8px 0 0 0;"><strong>🖥️ Hostname:</strong> ${this.hostname}</p>
                    </div>
                    
                    <div style="margin-bottom: 20px;">
                        <h4 style="color: #495057; margin-bottom: 15px;">📋 Issue Summary</h4>
                        ${batch.slice(0, 10).map((log) => `
                            <div style="background: ${log.level === 'error' ? '#fff5f5' : '#fff8e1'}; border-left: 4px solid ${log.level === 'error' ? '#dc3545' : '#fd7e14'}; padding: 10px 15px; margin-bottom: 8px; border-radius: 4px;">
                                <div style="font-weight: bold; color: #495057; margin-bottom: 5px;">
                                    <span style="background: ${log.level === 'error' ? '#dc3545' : '#fd7e14'}; color: white; padding: 2px 6px; border-radius: 3px; font-size: 10px;">${log.level.toUpperCase()}</span>
                                    ${log.timestamp}
                                </div>
                                <code style="font-family: 'Courier New', monospace; font-size: 12px; color: #721c24; word-break: break-all;">${log.message.substring(0, 200)}${log.message.length > 200 ? '...' : ''}</code>
                            </div>
                        `).join('')}
                        ${batch.length > 10 ? `<p style="text-align: center; color: #6c757d; font-style: italic;">... and ${batch.length - 10} more issues</p>` : ''}
                    </div>
                    
                    <div style="border-top: 1px solid #dee2e6; padding-top: 15px; margin-top: 20px;">
                        <p style="color: #6c757d; font-size: 12px; margin: 0;">
                            This is a batched alert from ${this.serviceName}. 
                            Please review the application logs for complete details.
                        </p>
                    </div>
                </div>
            </div>
        `;
    }
}

// Production-ready API transport with retry logic and circuit breaker
class ApiTransport extends winston.Transport {
    constructor(opts = {}) {
        super(opts);
        this.name = 'api';
        this.errorEndpoint = opts.errorEndpoint;
        this.warningEndpoint = opts.warningEndpoint;
        this.apiKey = opts.apiKey;
        this.timeout = opts.timeout || 10000;
        
        // Retry configuration
        this.maxRetries = opts.maxRetries || 3;
        this.retryDelay = opts.retryDelay || 1000;
        this.backoffMultiplier = opts.backoffMultiplier || 2;
        
        // Circuit breaker configuration
        this.circuitBreakerThreshold = opts.circuitBreakerThreshold || 5;
        this.circuitBreakerTimeout = opts.circuitBreakerTimeout || 60000; // 1 minute
        this.circuitBreakerState = 'CLOSED'; // CLOSED, OPEN, HALF_OPEN
        this.failureCount = 0;
        this.lastFailureTime = 0;
        
        // Rate limiting
        this.rateLimit = opts.rateLimit || 10; // requests per window
        this.rateLimitWindow = opts.rateLimitWindow || 60000; // 1 minute
        this.requestQueue = [];
        
        // Environment context
        this.environment = process.env.NODE_ENV || 'development';
        this.serviceName = opts.serviceName || 'Mimosa-Services-v3';
        this.hostname = os.hostname();
    }

    async log(info, callback) {
        setImmediate(async () => {
            try {
                // Check circuit breaker
                if (!this.isCircuitClosed()) {
                    transportLogger.warn('API circuit breaker is open, dropping log');
                    return;
                }

                // Check rate limiting
                if (!this.checkRateLimit()) {
                    transportLogger.warn('API rate limit exceeded, dropping log');
                    return;
                }

                const endpoint = this.getEndpoint(info.level);
                if (endpoint) {
                    await this.sendLogToApi(endpoint, info);
                }
            } catch (error) {
                transportLogger.error('API transport error:', error);
                this.recordFailure();
            }
        });
        callback();
    }

    isCircuitClosed() {
        const now = Date.now();
        
        switch (this.circuitBreakerState) {
            case 'CLOSED':
                return true;
            case 'OPEN':
                if (now - this.lastFailureTime >= this.circuitBreakerTimeout) {
                    this.circuitBreakerState = 'HALF_OPEN';
                    transportLogger.info('Circuit breaker transitioning to HALF_OPEN');
                    return true;
                }
                return false;
            case 'HALF_OPEN':
                return true;
            default:
                return false;
        }
    }

    checkRateLimit() {
        const now = Date.now();
        
        // Clean old requests from queue
        this.requestQueue = this.requestQueue.filter(
            timestamp => now - timestamp < this.rateLimitWindow
        );
        
        if (this.requestQueue.length >= this.rateLimit) {
            return false;
        }
        
        this.requestQueue.push(now);
        return true;
    }

    getEndpoint(level) {
        if (level === 'error' && this.errorEndpoint) {
            return this.errorEndpoint;
        } else if (level === 'warn' && this.warningEndpoint) {
            return this.warningEndpoint;
        }
        return null;
    }

    async sendLogToApi(endpoint, logInfo) {
        const payload = {
            timestamp: logInfo.timestamp || new Date().toISOString(),
            level: logInfo.level,
            message: logInfo.message,
            stack: logInfo.stack || null,
            service: this.serviceName,
            environment: this.environment,
            hostname: this.hostname,
            metadata: {
                pid: process.pid,
                memory: process.memoryUsage(),
                uptime: process.uptime(),
                nodeVersion: process.version,
                ...logInfo
            }
        };

        let lastError;
        for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
            try {
                const controller = new AbortController();
                const timeoutId = setTimeout(() => controller.abort(), this.timeout);

                const response = await fetch(endpoint, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'User-Agent': `${this.serviceName}/${this.environment}`,
                        'X-Service-Name': this.serviceName,
                        'X-Environment': this.environment,
                        'X-Hostname': this.hostname,
                        'X-Attempt': (attempt + 1).toString(),
                        ...(this.apiKey && { 'Authorization': `Bearer ${this.apiKey}` })
                    },
                    body: JSON.stringify(payload),
                    signal: controller.signal
                });

                clearTimeout(timeoutId);

                if (response.ok) {
                    this.recordSuccess();
                    transportLogger.debug('Log sent to API successfully', {
                        endpoint,
                        status: response.status,
                        attempt: attempt + 1,
                        level: logInfo.level
                    });
                    return;
                } else {
                    const errorText = await response.text().catch(() => 'Unknown error');
                    lastError = new Error(`API responded with ${response.status}: ${errorText}`);
                    
                    // Don't retry on client errors (4xx), only on server errors (5xx)
                    if (response.status >= 400 && response.status < 500) {
                        break;
                    }
                }
            } catch (error) {
                lastError = error;
                transportLogger.warn(`API call attempt ${attempt + 1} failed`, {
                    endpoint,
                    error: error.message,
                    attempt: attempt + 1
                });
            }

            // Wait before retry (exponential backoff)
            if (attempt < this.maxRetries) {
                const delay = this.retryDelay * Math.pow(this.backoffMultiplier, attempt);
                await new Promise(resolve => setTimeout(resolve, delay));
            }
        }

        // All retries failed
        this.recordFailure();
        transportLogger.error('Failed to send log to API after all retries', {
            endpoint,
            error: lastError?.message,
            level: logInfo.level,
            attempts: this.maxRetries + 1
        });
    }

    recordSuccess() {
        if (this.circuitBreakerState === 'HALF_OPEN') {
            this.circuitBreakerState = 'CLOSED';
            this.failureCount = 0;
            transportLogger.info('Circuit breaker closed after successful request');
        }
    }

    recordFailure() {
        this.failureCount++;
        this.lastFailureTime = Date.now();

        if (this.failureCount >= this.circuitBreakerThreshold) {
            this.circuitBreakerState = 'OPEN';
            transportLogger.warn('Circuit breaker opened due to repeated failures', {
                failureCount: this.failureCount,
                threshold: this.circuitBreakerThreshold
            });
        }
    }

    getStatus() {
        return {
            circuitBreakerState: this.circuitBreakerState,
            failureCount: this.failureCount,
            requestQueueLength: this.requestQueue.length,
            rateLimit: this.rateLimit,
            lastFailureTime: this.lastFailureTime ? new Date(this.lastFailureTime).toISOString() : null
        };
    }
}

// Production-ready logger configuration class
class AppLogger {
    constructor(options = {}) {
        this.logDir = options.logDir || './logs';
        this.maxSize = options.maxSize || MAX_LOG_SIZE;
        // Allow maxFiles to be explicitly set to false to disable rotation
        this.maxFiles = options.maxFiles === false ? false : (options.maxFiles || MAX_FILES);
        this.level = options.level || (process.env.NODE_ENV === 'production' ? 'info' : 'debug');
        // For test workers - use simple non-rotating filenames instead of date-based rotation
        this.useSimpleFilename = options.useSimpleFilename || false;
        
        // Email options with production defaults
        this.emailConfig = {
            enabled: false,
            rateLimit: 5,
            rateLimitWindow: 300000, // 5 minutes
            enableBatching: true,
            batchSize: 10,
            batchTimeout: 60000, // 1 minute
            serviceName: 'Mimosa-Services-v3',
            ...options.email
        };
        
        // API options with production defaults
        this.apiConfig = {
            maxRetries: 3,
            retryDelay: 1000,
            backoffMultiplier: 2,
            timeout: 10000,
            circuitBreakerThreshold: 5,
            circuitBreakerTimeout: 60000,
            rateLimit: 10,
            rateLimitWindow: 60000,
            serviceName: 'Mimosa-Services-v3',
            ...options.api
        };

        // Performance monitoring
        this.performanceMonitor = {
            enabled: options.performanceMonitor !== false,
            slowLogThreshold: options.slowLogThreshold || 1000, // 1 second
            logCount: 0,
            startTime: Date.now()
        };

        // Ensure log directory exists - use the returned directory (may be fallback)
        this.logDir = ensureLogDirectory(this.logDir);
        
        this.logger = this.createLogger();
        
        // Log directory creation immediately after logger is ready
        this.logger.info(`AppLogger initialized with log directory: ${this.logDir}`);
        
        this.setupProcessHandlers();
    }

    createLogger() {
        // Production-optimized format with performance considerations
        const productionFormat = winston.format.combine(
            winston.format.timestamp({
                format: 'YYYY-MM-DD HH:mm:ss.SSS'
            }),
            winston.format.errors({ stack: true }),
            winston.format.metadata({ fillExcept: ['message', 'level', 'timestamp', 'stack'] }),
            winston.format.json()
        );

        // Console format with colors and readability
        const consoleFormat = winston.format.combine(
            winston.format.timestamp({
                format: 'HH:mm:ss.SSS'
            }),
            winston.format.errors({ stack: true }),
            winston.format.colorize(),
            winston.format.printf(({ level, message, timestamp, stack, ...meta }) => {
                const metaStr = Object.keys(meta).length ? `\n${JSON.stringify(meta, null, 2)}` : '';
                const stackStr = stack ? `\n${stack}` : '';
                return `${timestamp} [${level}]: ${message}${metaStr}${stackStr}`;
            })
        );

        const transports = [];

        // Console transport (only in development or if explicitly enabled)
        if (process.env.NODE_ENV !== 'production' || process.env.ENABLE_CONSOLE_LOGS === 'true') {
            transports.push(new winston.transports.Console({
                level: this.level,
                format: consoleFormat,
                handleExceptions: true,
                handleRejections: true
            }));
        }

        // File transports with enhanced configuration
        if (this.useSimpleFilename) {
            // For test workers - use simple non-rotating file transports
            const simpleFileOptions = {
                maxsize: this.maxSize,
                format: productionFormat
            };

            // Error-only logs
            transports.push(new winston.transports.File({
                ...simpleFileOptions,
                filename: path.join(this.logDir, 'error.log'),
                level: 'error'
            }));

            // Warning and above
            transports.push(new winston.transports.File({
                ...simpleFileOptions,
                filename: path.join(this.logDir, 'warn.log'),
                level: 'warn'
            }));

            // All logs combined
            transports.push(new winston.transports.File({
                ...simpleFileOptions,
                filename: path.join(this.logDir, 'combined.log')
            }));

            // HTTP request logs (if enabled)
            if (process.env.ENABLE_HTTP_LOGS === 'true') {
                transports.push(new winston.transports.File({
                    ...simpleFileOptions,
                    filename: path.join(this.logDir, 'http.log'),
                    level: 'http'
                }));
            }
        } else {
            // Standard production setup with date-based rotation
            const fileTransportOptions = {
                datePattern: 'YYYY-MM-DD',
                maxSize: this.maxSize,
                ...(this.maxFiles !== false && { maxFiles: this.maxFiles }),
                format: productionFormat,
                auditFile: path.join(this.logDir, '.audit.json'),
                createSymlink: process.env.NODE_ENV !== 'production',
                symlinkName: 'current.log'
            };

            // Error-only logs
            transports.push(new winston.transports.DailyRotateFile({
                ...fileTransportOptions,
                filename: path.join(this.logDir, 'error-%DATE%.log'),
                level: 'error'
            }));

            // Warning and above
            transports.push(new winston.transports.DailyRotateFile({
                ...fileTransportOptions,
                filename: path.join(this.logDir, 'warn-%DATE%.log'),
                level: 'warn'
            }));

            // All logs combined
            transports.push(new winston.transports.DailyRotateFile({
                ...fileTransportOptions,
                filename: path.join(this.logDir, 'combined-%DATE%.log')
            }));

            // HTTP request logs (if enabled)
            if (process.env.ENABLE_HTTP_LOGS === 'true') {
                transports.push(new winston.transports.DailyRotateFile({
                    ...fileTransportOptions,
                    filename: path.join(this.logDir, 'http-%DATE%.log'),
                    level: 'http'
                }));
            }
        }

        // Add email transport if configured
        if (this.emailConfig.enabled && this.emailConfig.to && this.emailConfig.from) {
            transports.push(new EmailTransport({
                level: 'error',
                to: this.emailConfig.to,
                from: this.emailConfig.from,
                subject: this.emailConfig.subject || 'Application Error Alert',
                rateLimit: this.emailConfig.rateLimit,
                rateLimitWindow: this.emailConfig.rateLimitWindow,
                enableBatching: this.emailConfig.enableBatching,
                batchSize: this.emailConfig.batchSize,
                batchTimeout: this.emailConfig.batchTimeout,
                serviceName: this.emailConfig.serviceName
            }));
        }

        // Add API transport if configured
        if (this.apiConfig.errorEndpoint || this.apiConfig.warningEndpoint) {
            transports.push(new ApiTransport(this.apiConfig));
        }

        const logger = winston.createLogger({
            level: this.level,
            levels: LOG_LEVELS,
            format: productionFormat,
            transports: transports,
            exitOnError: false,
            handleExceptions: true,
            handleRejections: true,
            rejectionHandlers: this.useSimpleFilename ? [
                new winston.transports.File({
                    filename: path.join(this.logDir, 'rejections.log'),
                    maxsize: this.maxSize
                })
            ] : [
                new winston.transports.DailyRotateFile({
                    filename: path.join(this.logDir, 'rejections-%DATE%.log'),
                    datePattern: 'YYYY-MM-DD',
                    maxSize: this.maxSize,
                    ...(this.maxFiles !== false && { maxFiles: this.maxFiles })
                })
            ],
            exceptionHandlers: this.useSimpleFilename ? [
                new winston.transports.File({
                    filename: path.join(this.logDir, 'exceptions.log'),
                    maxsize: this.maxSize
                })
            ] : [
                new winston.transports.DailyRotateFile({
                    filename: path.join(this.logDir, 'exceptions-%DATE%.log'),
                    datePattern: 'YYYY-MM-DD',
                    maxSize: this.maxSize,
                    ...(this.maxFiles !== false && { maxFiles: this.maxFiles })
                })
            ]
        });

        // Add performance monitoring if enabled
        if (this.performanceMonitor.enabled) {
            this.setupPerformanceMonitoring(logger);
        }

        return logger;
    }

    setupPerformanceMonitoring(logger) {
        const originalLog = logger.log.bind(logger);
        
        logger.log = (level, message, meta, ...args) => {
            const startTime = Date.now();
            this.performanceMonitor.logCount++;
            
            const result = originalLog(level, message, meta, ...args);
            
            const duration = Date.now() - startTime;
            if (duration > this.performanceMonitor.slowLogThreshold) {
                transportLogger.warn('Slow logging operation detected', {
                    duration: `${duration}ms`,
                    level,
                    message: typeof message === 'string' ? message.substring(0, 100) : 'complex-message',
                    logCount: this.performanceMonitor.logCount
                });
            }
            
            return result;
        };
    }

    setupProcessHandlers() {
        // Graceful shutdown handler
        const gracefulShutdown = () => {
            // CRITICAL: Remove exception handlers FIRST to prevent cascade
            // When streams close, exception handlers try to write to closed streams
            // This causes ERR_STREAM_WRITE_AFTER_END which triggers more exceptions
            try {
                // Remove ALL exception/rejection handlers before closing streams
                this.logger.exceptions.unhandle();
                this.logger.rejections.unhandle();
                
                // Now safely close all transports
                this.logger.transports.forEach(transport => {
                    if (transport.close) {
                        transport.close();
                    }
                });
            } catch {
                // Silently ignore - we're shutting down anyway
            }
        };

        process.on('SIGINT', gracefulShutdown);
        process.on('SIGTERM', gracefulShutdown);
        process.on('exit', gracefulShutdown);
    }

    // Enhanced convenience methods with validation and context
    error(message, meta = {}) {
        this.logger.error(this.sanitizeMessage(message), this.enhanceMeta(meta, 'error'));
    }

    warn(message, meta = {}) {
        this.logger.warn(this.sanitizeMessage(message), this.enhanceMeta(meta, 'warn'));
    }

    info(message, meta = {}) {
        this.logger.info(this.sanitizeMessage(message), this.enhanceMeta(meta, 'info'));
    }

    debug(message, meta = {}) {
        this.logger.debug(this.sanitizeMessage(message), this.enhanceMeta(meta, 'debug'));
    }

    http(message, meta = {}) {
        this.logger.http(this.sanitizeMessage(message), this.enhanceMeta(meta, 'http'));
    }

    // Production-ready database operation logging
    logDbOperation(operation, table, success = true, meta = {}) {
        const duration = meta.duration || 0;
        const message = `Database ${operation} on ${table} ${success ? 'succeeded' : 'failed'}`;
        const logMeta = { 
            operation, 
            table, 
            success,
            duration: duration ? `${duration}ms` : undefined,
            category: 'database',
            ...meta 
        };
        
        if (!success) {
            this.error(message, logMeta);
        } else if (duration > 1000) { // Slow query warning
            this.warn(`${message} (slow query)`, logMeta);
        } else {
            this.info(message, logMeta);
        }
    }

    // Enhanced API call logging with performance metrics
    logApiCall(endpoint, method, status, duration = null, meta = {}) {
        const message = `${method} ${endpoint} - ${status}`;
        const logMeta = { 
            endpoint, 
            method, 
            status, 
            duration: duration ? `${duration}ms` : undefined,
            category: 'http',
            ...meta 
        };
        
        if (status >= 500) {
            this.error(`Server Error: ${message}`, logMeta);
        } else if (status >= 400) {
            this.warn(`Client Error: ${message}`, logMeta);
        } else if (status >= 300) {
            this.info(`Redirect: ${message}`, logMeta);
        } else if (duration && duration > 2000) {
            this.warn(`Slow Response: ${message}`, logMeta);
        } else {
            this.info(`Success: ${message}`, logMeta);
        }
    }

    // Security event logging
    logSecurityEvent(event, level = 'warn', meta = {}) {
        const message = `Security Event: ${event}`;
        const logMeta = {
            category: 'security',
            event,
            timestamp: new Date().toISOString(),
            ...meta
        };
        
        this[level](message, logMeta);
    }

    // User action logging with privacy considerations
    logUserAction(userId, action, resource = null, meta = {}) {
        // Hash user ID for privacy in production
        const hashedUserId = process.env.NODE_ENV === 'production' 
            ? this.hashUserId(userId) 
            : userId;
            
        const message = `User Action: ${action}${resource ? ` on ${resource}` : ''}`;
        const logMeta = {
            userId: hashedUserId,
            action,
            resource,
            category: 'user-action',
            ...meta
        };
        
        this.info(message, logMeta);
    }

    // Performance monitoring
    logPerformance(operation, duration, meta = {}) {
        const message = `Performance: ${operation}`;
        const logMeta = {
            operation,
            duration: `${duration}ms`,
            category: 'performance',
            ...meta
        };
        
        if (duration > 5000) {
            this.error(`Very Slow: ${message}`, logMeta);
        } else if (duration > 2000) {
            this.warn(`Slow: ${message}`, logMeta);
        } else {
            this.debug(`Fast: ${message}`, logMeta);
        }
    }

    // Business logic event logging
    logBusinessEvent(event, success = true, meta = {}) {
        const message = `Business Event: ${event} ${success ? 'completed' : 'failed'}`;
        const logMeta = {
            event,
            success,
            category: 'business',
            ...meta
        };
        
        if (success) {
            this.info(message, logMeta);
        } else {
            this.error(message, logMeta);
        }
    }

    // System health logging
    logSystemHealth(component, healthy = true, meta = {}) {
        const message = `System Health: ${component} is ${healthy ? 'healthy' : 'unhealthy'}`;
        const logMeta = {
            component,
            healthy,
            category: 'health',
            ...meta
        };
        
        if (healthy) {
            this.info(message, logMeta);
        } else {
            this.error(message, logMeta);
        }
    }

    // Helper methods
    sanitizeMessage(message) {
        if (typeof message !== 'string') {
            return JSON.stringify(message);
        }
        
        // Remove sensitive data patterns
        return message
            .replace(/password[=:]\s*[^\s]+/gi, 'password=***')
            .replace(/token[=:]\s*[^\s]+/gi, 'token=***')
            .replace(/key[=:]\s*[^\s]+/gi, 'key=***')
            .replace(/secret[=:]\s*[^\s]+/gi, 'secret=***');
    }

    enhanceMeta(meta, level) {
        // Handle non-object metadata (strings, numbers, etc.)
        const metaObj = (meta && typeof meta === 'object' && !Array.isArray(meta)) 
            ? meta 
            : { data: meta };
            
        return {
            timestamp: new Date().toISOString(),
            service: 'mimosa-services-v3',
            environment: process.env.NODE_ENV || 'development',
            pid: process.pid,
            level,
            ...metaObj
        };
    }

    hashUserId(userId) {
        // Simple hash for user ID privacy (in production, use crypto.createHash)
        return userId.toString().split('').reduce((a, b) => {
            a = ((a << 5) - a) + b.charCodeAt(0);
            return a & a;
        }, 0).toString(36);
    }

    // Get logger statistics
    getStats() {
        return {
            logCount: this.performanceMonitor.logCount,
            uptime: Date.now() - this.performanceMonitor.startTime,
            level: this.level,
            transports: this.logger.transports.length,
            emailTransportStatus: this.logger.transports
                .find(t => t instanceof EmailTransport)?.emailCount || 0,
            apiTransportStatus: this.logger.transports
                .find(t => t instanceof ApiTransport)?.getStatus() || null
        };
    }
}

// Export a production-ready singleton instance and the class
const logger = new AppLogger({
    logDir: process.env.LOG_DIR || './logs',
    level: process.env.LOG_LEVEL || 'info',
    maxSize: process.env.LOG_MAX_SIZE || '100m',
    maxFiles: process.env.LOG_MAX_FILES || '30d',
    
    // Email configuration with production settings
    email: {
        enabled: process.env.ERROR_EMAIL_TO && process.env.ERROR_EMAIL_FROM,
        to: process.env.ERROR_EMAIL_TO,
        from: process.env.ERROR_EMAIL_FROM,
        subject: process.env.ERROR_EMAIL_SUBJECT || 'Mimosa Services - Error Alert',
        rateLimit: parseInt(process.env.EMAIL_RATE_LIMIT) || 5,
        rateLimitWindow: parseInt(process.env.EMAIL_RATE_WINDOW) || 300000,
        enableBatching: process.env.EMAIL_BATCHING !== 'false',
        batchSize: parseInt(process.env.EMAIL_BATCH_SIZE) || 10,
        batchTimeout: parseInt(process.env.EMAIL_BATCH_TIMEOUT) || 60000,
        serviceName: 'Mimosa-Services-v3'
    },
    
    // API notification configuration
    api: {
        errorEndpoint: process.env.ERROR_API_ENDPOINT,
        warningEndpoint: process.env.WARNING_API_ENDPOINT,
        apiKey: process.env.API_NOTIFICATION_KEY,
        timeout: parseInt(process.env.API_TIMEOUT) || 10000,
        maxRetries: parseInt(process.env.API_MAX_RETRIES) || 3,
        retryDelay: parseInt(process.env.API_RETRY_DELAY) || 1000,
        circuitBreakerThreshold: parseInt(process.env.API_CIRCUIT_THRESHOLD) || 5,
        circuitBreakerTimeout: parseInt(process.env.API_CIRCUIT_TIMEOUT) || 60000,
        rateLimit: parseInt(process.env.API_RATE_LIMIT) || 10,
        rateLimitWindow: parseInt(process.env.API_RATE_WINDOW) || 60000,
        serviceName: 'Mimosa-Services-v3'
    },
    
    // Performance monitoring
    performanceMonitor: process.env.ENABLE_PERFORMANCE_MONITORING !== 'false',
    slowLogThreshold: parseInt(process.env.SLOW_LOG_THRESHOLD) || 1000
});

// Log startup information
logger.info('Production logging system initialized', {
    logDir: logger.logDir,
    level: logger.level,
    emailEnabled: logger.emailConfig.enabled,
    apiEnabled: !!(logger.apiConfig.errorEndpoint || logger.apiConfig.warningEndpoint),
    performanceMonitoring: logger.performanceMonitor.enabled
});

module.exports = { 
    logger, 
    AppLogger, 
    EmailTransport, 
    ApiTransport,
    transportLogger 
};