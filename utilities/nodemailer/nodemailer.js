const { createTransport } = require('nodemailer');
const config = require('@config');
const { AppLogger } = require('../winston/winston');

// Initialize logger for email operations
const emailLogger = new AppLogger({
    ...config.winston, 
    logDir: `${config.winston.logDir}/email`
});

// Production-ready email transporter with enhanced security and error handling
class EmailService {
    constructor() {
        this.transporter = null;
        this.config = config.nodemailer;
        this.initializeTransporter();
        this.setupEventHandlers();
    }

    /**
     * Initialize the email transporter with production security settings
     */
    initializeTransporter() {
        try {
            this.transporter = createTransport({
                ...this.config,
                // Production security enhancements
                pool: true, // Use connection pooling
                maxConnections: 5, // Limit concurrent connections
                maxMessages: 100, // Messages per connection
                rateDelta: 1000, // Rate limiting: 1 second between messages
                rateLimit: 5, // Max 5 messages per rateDelta period
                
                // Enhanced security options
                secure: this.config.port === 465, // true for 465, false for other ports
                requireTLS: true, // Require TLS
                tls: {
                    rejectUnauthorized: true, // Verify SSL certificates
                    minVersion: 'TLSv1.2', // Minimum TLS version
                    ciphers: 'HIGH:!aNULL:!MD5:!3DES:!DH:!RC4:!EXPORT' // Strong ciphers only
                },
                
                // Connection timeouts
                connectionTimeout: 60000, // 60 seconds
                greetingTimeout: 30000, // 30 seconds
                socketTimeout: 60000, // 60 seconds
                
                // Authentication retry logic
                authMethod: 'PLAIN',
                
                // Debug logging in development
                debug: process.env.NODE_ENV !== 'production',
                logger: process.env.NODE_ENV !== 'production'
            });

            emailLogger.info('Email transporter initialized successfully', {
                host: this.config.host,
                port: this.config.port,
                secure: this.config.port === 465,
                pooling: true
            });

        } catch (error) {
            emailLogger.error('Failed to initialize email transporter', {
                error: error.message,
                stack: error.stack
            });
            throw error;
        }
    }

    /**
     * Set up event handlers for connection monitoring
     */
    setupEventHandlers() {
        if (!this.transporter) return;

        this.transporter.on('idle', () => {
            emailLogger.debug('Email transporter is idle');
        });

        this.transporter.on('error', (error) => {
            emailLogger.error('Email transporter error', {
                error: error.message,
                code: error.code,
                command: error.command
            });
        });
    }

    /**
     * Verify transporter configuration and connection
     */
    async verifyConnection() {
        try {
            const isValid = await this.transporter.verify();
            if (isValid) {
                emailLogger.info('Email server connection verified successfully');
                return true;
            }
        } catch (error) {
            emailLogger.error('Email server connection verification failed', {
                error: error.message,
                code: error.code
            });
            return false;
        }
    }

    /**
     * Send email with comprehensive validation and error handling
     * @param {Object} mailOptions - Email options
     * @param {Object} metadata - Additional metadata for logging
     */
    async sendMail(mailOptions, metadata = {}) {
        const startTime = Date.now();
        const emailId = `email_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

        try {
            // Validate required fields
            const validation = this.validateMailOptions(mailOptions);
            if (!validation.valid) {
                throw new Error(`Email validation failed: ${validation.errors.join(', ')}`);
            }

            // Sanitize and prepare mail options
            const sanitizedOptions = this.sanitizeMailOptions(mailOptions);

            emailLogger.info('Sending email', {
                emailId: emailId,
                to: sanitizedOptions.to,
                subject: sanitizedOptions.subject,
                hasAttachments: !!(sanitizedOptions.attachments && sanitizedOptions.attachments.length > 0),
                metadata: metadata
            });

            const info = await this.transporter.sendMail(sanitizedOptions);
            const duration = Date.now() - startTime;

            emailLogger.info('Email sent successfully', {
                emailId: emailId,
                messageId: info.messageId,
                duration: `${duration}ms`,
                accepted: info.accepted,
                rejected: info.rejected,
                response: info.response
            });

            return {
                success: true,
                messageId: info.messageId,
                emailId: emailId,
                duration: duration,
                info: info
            };

        } catch (error) {
            const duration = Date.now() - startTime;
            
            emailLogger.error('Failed to send email', {
                emailId: emailId,
                error: error.message,
                code: error.code,
                command: error.command,
                duration: `${duration}ms`,
                to: mailOptions.to,
                subject: mailOptions.subject
            });

            return {
                success: false,
                error: error.message,
                emailId: emailId,
                duration: duration
            };
        }
    }

    /**
     * Validate email options
     * @param {Object} mailOptions - Email options to validate
     */
    validateMailOptions(mailOptions) {
        const errors = [];

        if (!mailOptions.to) errors.push('Recipient email (to) is required');
        if (!mailOptions.from) errors.push('Sender email (from) is required');
        if (!mailOptions.subject) errors.push('Email subject is required');
        if (!mailOptions.text && !mailOptions.html) errors.push('Email body (text or html) is required');

        // Email format validation
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (mailOptions.to && !emailRegex.test(mailOptions.to.split(',')[0].trim())) {
            errors.push('Invalid recipient email format');
        }
        if (mailOptions.from && !emailRegex.test(mailOptions.from)) {
            errors.push('Invalid sender email format');
        }

        // Subject length validation
        if (mailOptions.subject && mailOptions.subject.length > 200) {
            errors.push('Subject line too long (max 200 characters)');
        }

        return {
            valid: errors.length === 0,
            errors: errors
        };
    }

    /**
     * Sanitize email options for security
     * @param {Object} mailOptions - Email options to sanitize
     */
    sanitizeMailOptions(mailOptions) {
        return {
            from: mailOptions.from.trim(),
            to: mailOptions.to.trim(),
            cc: mailOptions.cc ? mailOptions.cc.trim() : undefined,
            bcc: mailOptions.bcc ? mailOptions.bcc.trim() : undefined,
            subject: mailOptions.subject.trim().substring(0, 200),
            text: mailOptions.text ? mailOptions.text.substring(0, 10000) : undefined,
            html: mailOptions.html ? mailOptions.html.substring(0, 50000) : undefined,
            attachments: mailOptions.attachments || undefined,
            priority: mailOptions.priority || 'normal',
            headers: {
                'X-Service': 'Mimosa-Services-v3',
                'X-Environment': process.env.NODE_ENV || 'development',
                ...(mailOptions.headers || {})
            }
        };
    }

    /**
     * Send template-based emails with predefined formats
     * @param {string} template - Template type
     * @param {Object} data - Template data
     * @param {string} to - Recipient email
     */
    async sendTemplateEmail(template, data, to) {
        const templates = {
            'error-alert': {
                subject: `🚨 Error Alert - ${data.service || 'Mimosa Services'}`,
                html: `
                    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
                        <h2 style="color: #d73502;">🚨 Error Alert</h2>
                        <p><strong>Service:</strong> ${data.service || 'Unknown'}</p>
                        <p><strong>Time:</strong> ${data.timestamp || new Date().toISOString()}</p>
                        <p><strong>Error:</strong> ${data.error}</p>
                        ${data.stack ? `<pre style="background: #f5f5f5; padding: 10px; border-radius: 5px; overflow-x: auto;"><code>${data.stack}</code></pre>` : ''}
                        <hr>
                        <p style="color: #666; font-size: 12px;">This is an automated alert from Mimosa Services v3</p>
                    </div>
                `
            },
            'warning-alert': {
                subject: `⚠️  Warning Alert - ${data.service || 'Mimosa Services'}`,
                html: `
                    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
                        <h2 style="color: #ff8c00;">⚠️ Warning Alert</h2>
                        <p><strong>Service:</strong> ${data.service || 'Unknown'}</p>
                        <p><strong>Time:</strong> ${data.timestamp || new Date().toISOString()}</p>
                        <p><strong>Warning:</strong> ${data.warning}</p>
                        <hr>
                        <p style="color: #666; font-size: 12px;">This is an automated alert from Mimosa Services v3</p>
                    </div>
                `
            }
        };

        const templateData = templates[template];
        if (!templateData) {
            throw new Error(`Unknown email template: ${template}`);
        }

        return await this.sendMail({
            from: this.config.auth.user,
            to: to,
            subject: templateData.subject,
            html: templateData.html
        }, { template: template });
    }

    /**
     * Close the transporter connection
     */
    async close() {
        if (this.transporter) {
            this.transporter.close();
            emailLogger.info('Email transporter closed');
        }
    }

    /**
     * Get transporter status
     */
    getStatus() {
        return {
            isInitialized: !!this.transporter,
            isIdle: this.transporter ? this.transporter.isIdle() : false,
            config: {
                host: this.config.host,
                port: this.config.port,
                secure: this.config.port === 465
            }
        };
    }
}

// Create singleton instance
const emailService = new EmailService();

// Legacy support - maintain backward compatibility
const emailTransporter = emailService.transporter;

module.exports = { 
    emailService, 
    emailTransporter, // For backward compatibility
    EmailService 
};