const Database = require('better-sqlite3');
const config = require('@config');
const path = require('path');
const fs = require('fs');

function createWALConnection(dbPath = './database_files/database.db', options = {}, logger) {
    try {
        // Handle null dbPath by using default
        if (!dbPath) {
            dbPath = './database_files/database.db';
        }
        
        // Convert relative path to absolute path from project root
        if (!path.isAbsolute(dbPath)) {
            dbPath = path.resolve(process.cwd(), dbPath);
        }
        
        console.log('Creating WAL connection to:', dbPath);
        
        // Handle null options by using empty object
        if (!options) {
            options = {};
        }
        
        // Fix options destructuring - use defaults if config doesn't have sqlite3_options
        const {
            cacheSize = (config.sqlite3_options?.cacheSize || -2000),
            mmapSize = (config.sqlite3_options?.mmapSize || 30000000000),
            busyTimeout = (config.sqlite3_options?.busyTimeout || 10000), // Increased from 5000 to 10000
            verbose = (config.sqlite3_options?.verbose || false)
        } = options;

        // Monitoring metrics storage
        const metrics = {
            queryCount: 0,
            slowQueries: [],
            errors: {},
            lastSizeCheck: 0,
            sizeHistory: [],
            queryTimes: {},
            failedQueries: {}
        };

        // Constants for monitoring
        const SLOW_QUERY_THRESHOLD = 100; // ms
        const SIZE_CHECK_INTERVAL = 3600000; // 1 hour in ms
        const MAX_SLOW_QUERIES = 100;
        const MAX_ERROR_ENTRIES = 1000;

        // Ensure directory exists
        try {
            const dbDir = path.dirname(dbPath);
            if (!fs.existsSync(dbDir)) {
                fs.mkdirSync(dbDir, { recursive: true });
            }
        } catch (err) {
            logger.error('Creating database directory', err);
            throw err;
        }

        // Create database connection
        let db;
        try {
            db = new Database(dbPath, {
                verbose: verbose ? console.log : null,
                fileMustExist: false,
                timeout: busyTimeout // Set timeout on connection creation
            });
        } catch (err) {
            logger.error('Opening database file', err);
            throw err;
        }

        // Configure WAL mode and performance settings
        try {
            // Set busy_timeout FIRST before other pragmas
            db.pragma(`busy_timeout = ${busyTimeout}`);
            db.pragma('journal_mode = WAL');
            db.pragma('synchronous = NORMAL');
            db.pragma(`cache_size = ${cacheSize}`);
            db.pragma('temp_store = memory');
            db.pragma(`mmap_size = ${mmapSize}`);
        } catch (err) {
            logger.error('Applying PRAGMA settings', err);
            throw err;
        }

        // Create tables if they don't exist
        //calls_made_today should not be reset for 
        try {
            db.exec(`
                CREATE TABLE IF NOT EXISTS account (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT,
                    provider TEXT NOT NULL,
                    provider_id TEXT NOT NULL,
                    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
                );

                CREATE TABLE IF NOT EXISTS notifications (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    worker_id TEXT,
                    message TEXT,
                    type TEXT,
                    created_at DATETIME DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
                    updated_at DATETIME DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
                );
                CREATE INDEX IF NOT EXISTS idx_notifications_worker_id ON notifications(worker_id);
                CREATE INDEX IF NOT EXISTS idx_notifications_updated_at ON notifications(updated_at);
                -- Note: idx_notifications_type index is created in migration section below


                CREATE TABLE IF NOT EXISTS apilimits (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    account_id TEXT NOT NULL,
                    api_label TEXT NOT NULL,
                    limit_day INTEGER DEFAULT 0,
                    limit_week INTEGER DEFAULT 0,
                    limit_month INTEGER DEFAULT 0,
                    limit_set_day INTEGER,
                    limit_set_week INTEGER,
                    limit_set_month INTEGER,
                    delay_min INTEGER DEFAULT 1000,
                    delay_max INTEGER DEFAULT 3000,
                    priority INTEGER,
                    week_constraint INTEGER DEFAULT 0,
                    day_constraint INTEGER DEFAULT 0,
                    active INTEGER DEFAULT 0,
                    pg_id TEXT NOT NULL,
                    calls_made_day INTEGER DEFAULT 0,
                    calls_made_week INTEGER DEFAULT 0,
                    calls_made_month INTEGER DEFAULT 0,
                    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
                );
                CREATE TABLE IF NOT EXISTS account_files (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    account_id TEXT NOT NULL,
                    file_id TEXT NOT NULL UNIQUE,
                    filename TEXT,
                    file_size INTEGER,
                    mime_type TEXT,
                    s3_location TEXT,
                    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
                );
                CREATE INDEX IF NOT EXISTS idx_account_id ON account_files(account_id);
                CREATE INDEX IF NOT EXISTS idx_file_id ON account_files(file_id);
                CREATE INDEX IF NOT EXISTS idx_created_at ON account_files(created_at);
                
                -- Add monitoring table for database metrics
                CREATE TABLE IF NOT EXISTS db_metrics (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    metric_type TEXT NOT NULL,
                    metric_value TEXT NOT NULL,
                    recorded_at DATETIME DEFAULT CURRENT_TIMESTAMP
                );

                -- Opt-out tracking for compliance
                CREATE TABLE IF NOT EXISTS opt_out_profiles (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    account_id TEXT NOT NULL,
                    provider_id TEXT NOT NULL,
                    reason TEXT,
                    source TEXT DEFAULT 'auto',
                    confidence REAL DEFAULT 1.0,
                    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
                );
                CREATE INDEX IF NOT EXISTS idx_opt_out_account_provider ON opt_out_profiles(account_id, provider_id);
            `);
        } catch (err) {
            logger.error('Creating tables', err);
            throw err;
        }

        // Migrate existing tables - add missing columns
        try {
            // Check if notifications table has all required columns
            const notificationColumns = db.pragma("table_info('notifications')");
            const notificationColumnNames = notificationColumns.map(col => col.name);
            
            const notificationRequiredColumns = [
                { name: 'message', type: 'TEXT', default: 'NULL' },
                { name: 'type', type: 'TEXT', default: 'NULL' }
            ];

            for (const column of notificationRequiredColumns) {
                if (!notificationColumnNames.includes(column.name)) {
                    logger.info(`Migrating notifications table: adding ${column.name} column`);
                    const defaultValue = column.default === 'NULL' ? '' : ` DEFAULT ${column.default}`;
                    db.exec(`ALTER TABLE notifications ADD COLUMN ${column.name} ${column.type}${defaultValue}`);
                }
            }

            // Create index for type column if it was just added or if it doesn't exist
            if (!notificationColumnNames.includes('type')) {
                db.exec(`CREATE INDEX IF NOT EXISTS idx_notifications_type ON notifications(type)`);
            }

            // Check if apilimits table has all required columns
            const apiLimitColumns = db.pragma("table_info('apilimits')");
            const columnNames = apiLimitColumns.map(col => col.name);
            
            const requiredColumns = [
                { name: 'limit_month', type: 'INTEGER', default: '0' },
                { name: 'limit_set_month', type: 'INTEGER', default: 'NULL' },
                { name: 'calls_made_month', type: 'INTEGER', default: '0' }
            ];

            for (const column of requiredColumns) {
                if (!columnNames.includes(column.name)) {
                    logger.info(`Migrating apilimits table: adding ${column.name} column`);
                    const defaultValue = column.default === 'NULL' ? '' : ` DEFAULT ${column.default}`;
                    db.exec(`ALTER TABLE apilimits ADD COLUMN ${column.name} ${column.type}${defaultValue}`);
                }
            }
        } catch (err) {
            logger.error('Migrating database schema', err);
            throw err;
        }

        // Function to check database size and growth
        const checkDatabaseSize = () => {
            try {
                const stats = fs.statSync(dbPath);
                const sizeInMB = stats.size / (1024 * 1024);
                const now = Date.now();
                
                // Calculate growth rate if we have previous measurements
                if (metrics.sizeHistory.length > 0) {
                    const lastRecord = metrics.sizeHistory[metrics.sizeHistory.length - 1];
                    const growthMB = sizeInMB - lastRecord.size;
                    const timeDiffHours = (now - lastRecord.timestamp) / 3600000;
                    const growthRate = growthMB / timeDiffHours;
                    
                    if (growthRate > 10) { // Alert if growing more than 10MB per hour
                        logger.warn(`Database growing rapidly: ${growthRate.toFixed(2)}MB/hour`);
                    }
                    
                    // Store growth metrics in database
                    const metricStmt = db.prepare(`
                        INSERT INTO db_metrics (metric_type, metric_value) 
                        VALUES ('size_mb', ?), ('growth_rate_mb_per_hour', ?)
                    `);
                    metricStmt.run(sizeInMB.toFixed(2), growthRate.toFixed(4));
                }
                
                // Add current size to history
                metrics.sizeHistory.push({
                    timestamp: now,
                    size: sizeInMB
                });
                
                // Keep only last 30 measurements
                if (metrics.sizeHistory.length > 30) {
                    metrics.sizeHistory.shift();
                }
                
                // Log size info
                logger.info(`Database size: ${sizeInMB.toFixed(2)}MB`);
                
                // Alert if database is getting large
                if (sizeInMB > 1000) {
                    logger.warn(`Database size exceeds 1GB: ${sizeInMB.toFixed(2)}MB`);
                }
                
                metrics.lastSizeCheck = now;
            } catch (err) {
                logger.error('Checking database size', err);
            }
        };

        // Enhanced error tracking with query context
        const trackError = (queryName, error, params) => {
            // Sanitize parameters for logging (remove sensitive data)
            const sanitizedParams = params ? JSON.stringify(params).replace(/(password|token|secret)":"[^"]+"/g, '$1":"[REDACTED]"') : 'none';
            
            // Create error key with query name and error code
            const errorKey = `${queryName}:${error.code || 'UNKNOWN'}`;
            
            if (!metrics.errors[errorKey]) {
                metrics.errors[errorKey] = {
                    count: 0,
                    lastOccurred: null,
                    samples: []
                };
            }
            
            // Update error tracking
            metrics.errors[errorKey].count++;
            metrics.errors[errorKey].lastOccurred = new Date().toISOString();
            
            // Add error sample with context
            if (metrics.errors[errorKey].samples.length < 10) {
                metrics.errors[errorKey].samples.push({
                    message: error.message,
                    stack: error.stack,
                    params: sanitizedParams,
                    timestamp: new Date().toISOString()
                });
            }
            
            // Track failed queries
            if (!metrics.failedQueries[queryName]) {
                metrics.failedQueries[queryName] = 0;
            }
            metrics.failedQueries[queryName]++;
            
            // Log detailed error
            logger.error(`Query '${queryName}' failed`, {
                error: error.message,
                code: error.code,
                params: sanitizedParams,
                stack: error.stack
            });
            
            // Limit size of error tracking
            if (Object.keys(metrics.errors).length > MAX_ERROR_ENTRIES) {
                // Remove oldest entry
                const oldestKey = Object.keys(metrics.errors)
                    .sort((a, b) => new Date(metrics.errors[a].lastOccurred) - new Date(metrics.errors[b].lastOccurred))[0];
                delete metrics.errors[oldestKey];
            }
        };

        // Enhanced prepared statement with monitoring
        const safePrepare = (label, sql) => {
            try {
                const stmt = db.prepare(sql);
                
                // Initialize query timing metrics
                if (!metrics.queryTimes[label]) {
                    metrics.queryTimes[label] = {
                        count: 0,
                        totalTime: 0,
                        min: Number.MAX_SAFE_INTEGER,
                        max: 0,
                        avg: 0,
                        slow: 0
                    };
                }
                
                return stmt;
            } catch (err) {
                logger.error(`Preparing statement: ${label}`, err);
                throw err;
            }
        };

        const DEFAULT_RETRIES = 5;
        const BASE_DELAY_MS = 50;

        // Enhanced runWithRetry with performance monitoring
        async function runWithRetry(stmt, params = [], options = {}) {
            const { retries = DEFAULT_RETRIES, baseDelay = BASE_DELAY_MS } = options;
            let attempt = 0;
            const startTime = Date.now();
            const queryName = stmt.name || 'unnamed_query';
            
            metrics.queryCount++;
            
            try {
                while (true) {
                    try {
                        const result = stmt.run(...params);
                        
                        // Record query performance metrics
                        const duration = Date.now() - startTime;
                        recordQueryMetrics(queryName, duration);
                        
                        return result;
                    } catch (err) {
                        if (err.code === 'SQLITE_BUSY' && attempt < retries) {
                            attempt++;
                            const delay = baseDelay * attempt;
                            logger.warn(
                                `SQLITE_BUSY (${queryName}) – ` +
                                `attempt ${attempt}/${retries}, retrying in ${delay}ms`
                            );
                            await new Promise(res => setTimeout(res, delay));
                            continue;
                        }
                        
                        // Track the error with context
                        trackError(queryName, err, params);
                        
                        logger.error(`Statement failed after ${attempt} retries`, err);
                        throw err;
                    }
                }
            } finally {
                // Check if it's time to log database size
                const now = Date.now();
                if (now - metrics.lastSizeCheck > SIZE_CHECK_INTERVAL) {
                    checkDatabaseSize();
                }
            }
        }

        // Function to record query metrics
        function recordQueryMetrics(queryName, duration) {
            if (!metrics.queryTimes[queryName]) {
                metrics.queryTimes[queryName] = {
                    count: 0,
                    totalTime: 0,
                    min: duration,
                    max: duration,
                    avg: duration,
                    slow: 0
                };
            } else {
                const stats = metrics.queryTimes[queryName];
                stats.count++;
                stats.totalTime += duration;
                stats.min = Math.min(stats.min, duration);
                stats.max = Math.max(stats.max, duration);
                stats.avg = stats.totalTime / stats.count;
            }
            
            // Track slow queries
            if (duration > SLOW_QUERY_THRESHOLD) {
                metrics.queryTimes[queryName].slow++;
                
                // Add to slow queries list with context
                metrics.slowQueries.push({
                    queryName,
                    duration,
                    timestamp: new Date().toISOString()
                });
                
                // Log slow query
                logger.warn(`Slow query detected: ${queryName} (${duration}ms)`);
                
                // Keep slow queries list at reasonable size
                if (metrics.slowQueries.length > MAX_SLOW_QUERIES) {
                    metrics.slowQueries.shift();
                }
                
                // Store slow query in database for long-term analysis
                try {
                    const metricStmt = db.prepare(`
                        INSERT INTO db_metrics (metric_type, metric_value) 
                        VALUES ('slow_query', ?)
                    `);
                    metricStmt.run(JSON.stringify({
                        query: queryName,
                        duration,
                        timestamp: new Date().toISOString()
                    }));
                } catch (err) {
                    logger.error('Failed to store slow query metric', err);
                }
            }
        }

        // Enhanced getWithRetry with performance monitoring
        async function getWithRetry(stmt, params = [], options = {}) {
            const { retries = DEFAULT_RETRIES, baseDelay = BASE_DELAY_MS } = options;
            let attempt = 0;
            const startTime = Date.now();
            const queryName = stmt.name || 'unnamed_get';
            
            metrics.queryCount++;
            
            try {
                while (true) {
                    try {
                        const result = stmt.get(...params);
                        
                        // Record query performance metrics
                        const duration = Date.now() - startTime;
                        recordQueryMetrics(queryName, duration);
                        
                        return result;
                    } catch (err) {
                        if (err.code === 'SQLITE_BUSY' && attempt < retries) {
                            attempt++;
                            const delay = baseDelay * attempt;
                            logger.warn(
                                `SQLITE_BUSY (${queryName}) – ` +
                                `attempt ${attempt}/${retries}, retrying in ${delay}ms`
                            );
                            await new Promise(res => setTimeout(res, delay));
                            continue;
                        }
                        
                        // Track the error with context
                        trackError(queryName, err, params);
                        
                        logger.error(`Get failed after ${attempt} retries`, err);
                        throw err;
                    }
                }
            } finally {
                // Check database size periodically
                const now = Date.now();
                if (now - metrics.lastSizeCheck > SIZE_CHECK_INTERVAL) {
                    checkDatabaseSize();
                }
            }
        }

        // Enhanced allWithRetry with performance monitoring
        async function allWithRetry(stmt, params = [], options = {}) {
            const { retries = DEFAULT_RETRIES, baseDelay = BASE_DELAY_MS } = options;
            let attempt = 0;
            const startTime = Date.now();
            const queryName = stmt.name || 'unnamed_all';
            
            metrics.queryCount++;
            
            try {
                while (true) {
                    try {
                        const result = stmt.all(...params);
                        
                        // Record query performance metrics
                        const duration = Date.now() - startTime;
                        recordQueryMetrics(queryName, duration);
                        
                        // Log query result size for potential optimization opportunities
                        if (result && result.length > 1000) {
                            logger.warn(`Large result set (${result.length} rows) from query: ${queryName}`);
                        }
                        
                        return result;
                    } catch (err) {
                        if (err.code === 'SQLITE_BUSY' && attempt < retries) {
                            attempt++;
                            const delay = baseDelay * attempt;
                            logger.warn(
                                `SQLITE_BUSY (${queryName}) – ` +
                                `attempt ${attempt}/${retries}, retrying in ${delay}ms`
                            );
                            await new Promise(res => setTimeout(res, delay));
                            continue;
                        }
                        
                        // Track the error with context
                        trackError(queryName, err, params);
                        
                        logger.error(`All failed after ${attempt} retries`, err);
                        throw err;
                    }
                }
            } finally {
                // Check database size periodically
                const now = Date.now();
                if (now - metrics.lastSizeCheck > SIZE_CHECK_INTERVAL) {
                    checkDatabaseSize();
                }
            }
        }

        // Fix the account queries - aligned with the database schema
        const queries = {
            // Account table queries
            insertAccount: safePrepare("insertAccount", `
                INSERT INTO account (name, provider, provider_id) 
                VALUES (?, ?, ?)
            `),
            getAccountById: safePrepare("getAccountById", `
                SELECT * FROM account WHERE id = ?
            `),
            getAllAccounts: safePrepare("getAllAccounts", `
                SELECT * FROM account ORDER BY created_at DESC
            `),
            updateAccount: safePrepare('updateAccount',
                `UPDATE account SET name = ?, provider = ?, provider_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`),

            deleteAccount: safePrepare('deleteAccount',
                `DELETE FROM account WHERE id = ?`),

            // API Limits table queries - fixed to match schema definition
            insertApiLimit: safePrepare('insertApiLimit',
                `INSERT INTO apilimits (account_id, api_label, limit_day, limit_week, limit_month, limit_set_day, limit_set_week, limit_set_month, delay_min, delay_max, priority, week_constraint, day_constraint, active, calls_made_day, calls_made_week, calls_made_month, pg_id) 
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),

            getApiLimitById: safePrepare('getApiLimitById',
                `SELECT * FROM apilimits WHERE id = ?`),

            getApiLimitsByAccount: safePrepare('getApiLimitsByAccount',
                `SELECT * FROM apilimits WHERE account_id = ?`),

            updateApiLimit: safePrepare('updateApiLimit',
                `UPDATE apilimits SET limit_day = ?, limit_week = ?, limit_month = ?, limit_set_day = ?, limit_set_week = ?, limit_set_month = ?, delay_min = ?, delay_max = ?, priority = ?, week_constraint = ?, day_constraint = ?, active = ?, calls_made_day = ?, calls_made_week = ?, calls_made_month = ?, 
                updated_at = CURRENT_TIMESTAMP WHERE id = ?`),

            deleteApiLimit: safePrepare('deleteApiLimit',
                `DELETE FROM apilimits WHERE id = ?`),

            // Account Files table queries
            insertAccountFile: safePrepare('insertAccountFile',
                `INSERT INTO account_files (account_id, file_id, filename, file_size, mime_type, s3_location) 
                VALUES (?, ?, ?, ?, ?, ?)`),

            getAccountFileById: safePrepare('getAccountFileById',
                `SELECT * FROM account_files WHERE id = ?`),

            getAccountFilesByAccount: safePrepare('getAccountFilesByAccount',
                `SELECT * FROM account_files WHERE account_id = ?`),

            getAccountFileByFileId: safePrepare('getAccountFileByFileId',
                `SELECT * FROM account_files WHERE file_id = ?`),

            updateAccountFile: safePrepare('updateAccountFile',
                `UPDATE account_files SET filename = ?, file_size = ?, mime_type = ?, s3_location = ?,
                updated_at = CURRENT_TIMESTAMP WHERE id = ?`),

            deleteAccountFile: safePrepare('deleteAccountFile',
                `DELETE FROM account_files WHERE id = ?`),

            deleteAccountFileByFileId: safePrepare('deleteAccountFileByFileId',
                `DELETE FROM account_files WHERE file_id = ?`),

            getAllAccountFiles: safePrepare('getAllAccountFiles',
                `SELECT * FROM account_files`),
                
            // Monitoring queries
            getQueryStats: safePrepare('getQueryStats',
                `SELECT * FROM db_metrics WHERE metric_type = ? ORDER BY recorded_at DESC LIMIT ?`),
                
            getSlowQueries: safePrepare('getSlowQueries',
                `SELECT * FROM db_metrics WHERE metric_type = 'slow_query' 
                ORDER BY recorded_at DESC LIMIT ?`),
                
            getDbSizeHistory: safePrepare('getDbSizeHistory',
                `SELECT * FROM db_metrics WHERE metric_type = 'size_mb' 
                ORDER BY recorded_at DESC LIMIT ?`),
            // Notification table queries
            insertNotification: safePrepare('insertNotification',
                `INSERT INTO notifications (worker_id, message, type) VALUES (?, ?, ?)`),

            getNotificationById: safePrepare('getNotificationById',
                `SELECT * FROM notifications WHERE id = ?`),

            getAllNotifications: safePrepare('getAllNotifications',
                `SELECT * FROM notifications ORDER BY updated_at DESC`),

            getNotificationsByWorkerId: safePrepare('getNotificationsByWorkerId',
                `SELECT * FROM notifications WHERE worker_id = ? ORDER BY updated_at DESC`),

            getNotificationsByWorkerIdAndType: safePrepare('getNotificationsByWorkerIdAndType',
                `SELECT * FROM notifications WHERE worker_id = ? AND type = ? ORDER BY updated_at DESC`),

            getOldestNotificationByWorkerIdAndType: safePrepare('getOldestNotificationByWorkerIdAndType',
                `SELECT id FROM notifications WHERE worker_id = ? AND type = ? ORDER BY updated_at ASC LIMIT 1`),

            countNotificationsByWorkerIdAndType: safePrepare('countNotificationsByWorkerIdAndType',
                `SELECT COUNT(*) as count FROM notifications WHERE worker_id = ? AND type = ?`),

            countNotificationsByWorkerId: safePrepare('countNotificationsByWorkerId',
                `SELECT COUNT(*) as count FROM notifications WHERE worker_id = ?`),

            getOldestNotificationByWorkerId: safePrepare('getOldestNotificationByWorkerId',
                `SELECT id FROM notifications WHERE worker_id = ? ORDER BY updated_at ASC LIMIT 1`),

            updateNotification: safePrepare('updateNotification',
                `UPDATE notifications SET worker_id = ?, message = ?, type = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') 
                WHERE id = ?`),

            deleteNotification: safePrepare('deleteNotification',
                `DELETE FROM notifications WHERE id = ?`),

            deleteNotificationsByWorkerId: safePrepare('deleteNotificationsByWorkerId',
                `DELETE FROM notifications WHERE worker_id = ?`),

            getRecentNotifications: safePrepare('getRecentNotifications',
                `SELECT * FROM notifications 
                WHERE created_at > datetime('now', '-1 day') 
                ORDER BY updated_at DESC LIMIT ?`),

            // Opt-out tracking queries
            insertOptOut: safePrepare('insertOptOut',
                `INSERT INTO opt_out_profiles (account_id, provider_id, reason, source, confidence) VALUES (?, ?, ?, ?, ?)`),

            getOptOut: safePrepare('getOptOut',
                `SELECT * FROM opt_out_profiles WHERE account_id = ? AND provider_id = ? LIMIT 1`),

            getOptOutsByAccount: safePrepare('getOptOutsByAccount',
                `SELECT * FROM opt_out_profiles WHERE account_id = ? ORDER BY created_at DESC`),

            deleteOptOut: safePrepare('deleteOptOut',
                `DELETE FROM opt_out_profiles WHERE account_id = ? AND provider_id = ?`),
                
        };

        // Helpers aligned with prepared statements
        const helpers = {
            // Account CRUD
            async insertAccount(name, provider, provider_id) {
                return runWithRetry(
                    queries.insertAccount,
                    [name, provider, provider_id]
                );
            },

            async getAccountById(id) {
                return getWithRetry(queries.getAccountById, [id]);
            },

            async getAllAccounts() {
                return allWithRetry(queries.getAllAccounts);
            },

            async updateAccount(id, name, provider, provider_id) {
                return runWithRetry(
                    queries.updateAccount,
                    [name, provider, provider_id, id]
                );
            },

            async deleteAccount(id) {
                return runWithRetry(queries.deleteAccount, [id]);
            },

            // API Limits CRUD - updated to match PostgreSQL schema
            async insertApiLimit(account_id, api_label, limit_day, limit_week, limit_month, limit_set_day, limit_set_week, limit_set_month, delay_min, delay_max, priority, week_constraint, day_constraint, active, calls_made_day, calls_made_week, calls_made_month, pg_id) {
                return runWithRetry(
                    queries.insertApiLimit,
                    [account_id, api_label, limit_day, limit_week, limit_month, limit_set_day, limit_set_week, limit_set_month, delay_min, delay_max, priority, week_constraint, day_constraint, active, calls_made_day, calls_made_week, calls_made_month, pg_id]
                );
            },

            async getApiLimitById(id) {
                return getWithRetry(queries.getApiLimitById, [id]);
            },

            async getApiLimitsByAccount(account_id) {
                return allWithRetry(queries.getApiLimitsByAccount, [account_id]);
            },

            // Fixed missing query definition
            async getApiLimitsByJob(account_id, api_label) {
                // Create an ad-hoc query since this wasn't defined in the prepared statements
                const stmt = db.prepare('SELECT * FROM apilimits WHERE account_id = ? AND api_label = ?');
                return allWithRetry(stmt, [account_id, api_label]);
            },

            // Fixed parameter order to match prepared statement definition
            async updateApiLimit(id, limit_day, limit_week, limit_month, limit_set_day, limit_set_week, limit_set_month, delay_min, delay_max, priority, week_constraint, day_constraint, active, calls_made_day, calls_made_week, calls_made_month) {
                return runWithRetry(
                    queries.updateApiLimit,
                    [limit_day, limit_week, limit_month, limit_set_day, limit_set_week, limit_set_month, delay_min, delay_max, priority, week_constraint, day_constraint, active, calls_made_day, calls_made_week, calls_made_month, id]
                );
            },

            async deleteApiLimit(id) {
                return runWithRetry(queries.deleteApiLimit, [id]);
            },

            // Account Files CRUD
            async insertAccountFile(
                account_id,
                file_id,
                filename = null,
                file_size = null,
                mime_type = null,
                s3_location = null
            ) {
                return runWithRetry(
                    queries.insertAccountFile,
                    [account_id, file_id, filename, file_size, mime_type, s3_location]
                );
            },

            async getAccountFileById(id) {
                return getWithRetry(queries.getAccountFileById, [id]);
            },

            async getAccountFilesByAccount(account_id) {
                return allWithRetry(queries.getAccountFilesByAccount, [account_id]);
            },

            async getAccountFileByFileId(file_id) {
                return getWithRetry(queries.getAccountFileByFileId, [file_id]);
            },

            async updateAccountFile(id, filename, file_size, mime_type, s3_location) {
                return runWithRetry(
                    queries.updateAccountFile,
                    [filename, file_size, mime_type, s3_location, id]
                );
            },

            async deleteAccountFile(id) {
                return runWithRetry(queries.deleteAccountFile, [id]);
            },

            async deleteAccountFileByFileId(file_id) {
                return runWithRetry(queries.deleteAccountFileByFileId, [file_id]);
            },

            async getAllAccountFiles() {
                return allWithRetry(queries.getAllAccountFiles);
            },
            
            // Monitoring helpers
            async getQueryStats(limit = 100) {
                return allWithRetry(queries.getQueryStats, ['query_stats', limit]);
            },
            
            async getSlowQueries(limit = 100) {
                return allWithRetry(queries.getSlowQueries, [limit]);
            },
            
            async getDbSizeHistory(limit = 30) {
                return allWithRetry(queries.getDbSizeHistory, [limit]);
            },



            // Notifications CRUD
            // Insert notification with automatic management of 100 most recent per worker
            async insertNotification(worker_id, type, message) {
                try {
                    // Count ALL notifications for this worker (100 total cap)
                    const { count } = await getWithRetry(
                        queries.countNotificationsByWorkerId,
                        [worker_id]
                    );

                    if (count >= 100) {
                        // Get the oldest notification regardless of type
                        const oldest = await getWithRetry(
                            queries.getOldestNotificationByWorkerId,
                            [worker_id]
                        );

                        if (oldest && oldest.id) {
                            // Update the oldest notification instead of inserting
                            return runWithRetry(
                                queries.updateNotification,
                                [worker_id, message, type, oldest.id]
                            );
                        }
                    }

                    // Insert new notification if under limit
                    return runWithRetry(
                        queries.insertNotification,
                        [worker_id, message, type]
                    );
                } catch (err) {
                    logger.error('Failed to insert notification', err);
                    throw err;
                }
            },

            async getNotificationById(id) {
                return getWithRetry(queries.getNotificationById, [id]);
            },

            async getAllNotifications() {
                return allWithRetry(queries.getAllNotifications);
            },

            async getNotificationsByWorkerId(worker_id) {
                return allWithRetry(queries.getNotificationsByWorkerId, [worker_id]);
            },

            async getNotificationsByWorkerIdAndType(worker_id, type) {
                return allWithRetry(queries.getNotificationsByWorkerIdAndType, [worker_id, type]);
            },

            async updateNotification(id, worker_id, message, type) {
                return runWithRetry(
                    queries.updateNotification,
                    [worker_id, message, type, id]
                );
            },

            async deleteNotification(id) {
                return runWithRetry(queries.deleteNotification, [id]);
            },

            async deleteNotificationsByWorkerId(worker_id) {
                return runWithRetry(queries.deleteNotificationsByWorkerId, [worker_id]);
            },

            async getRecentNotifications(limit = 50) {
                return allWithRetry(queries.getRecentNotifications, [limit]);
            },

            async purgeOldNotifications(days = 30) {
                const stmt = db.prepare(`
                    DELETE FROM notifications 
                    WHERE created_at < datetime('now', '-' || ? || ' days')
                `);
                return runWithRetry(stmt, [days]);
            },

            // Opt-out tracking helpers
            async insertOptOut(account_id, provider_id, reason, source = 'auto', confidence = 1.0) {
                return runWithRetry(queries.insertOptOut, [account_id, provider_id, reason, source, confidence]);
            },

            async isOptedOut(account_id, provider_id) {
                const row = await getWithRetry(queries.getOptOut, [account_id, provider_id]);
                return !!row;
            },

            async getOptOutsByAccount(account_id) {
                return allWithRetry(queries.getOptOutsByAccount, [account_id]);
            },

            async deleteOptOut(account_id, provider_id) {
                return runWithRetry(queries.deleteOptOut, [account_id, provider_id]);
            },
            
            // New helper to get database metrics and stats
            getMetrics() {
                return {
                    queryCount: metrics.queryCount,
                    slowQueries: metrics.slowQueries,
                    queryPerformance: metrics.queryTimes,
                    mostFrequentErrors: Object.entries(metrics.errors)
                        .sort((a, b) => b[1].count - a[1].count)
                        .slice(0, 10)
                        .map(([key, data]) => ({
                            query: key.split(':')[0],
                            errorCode: key.split(':')[1],
                            count: data.count,
                            lastOccurred: data.lastOccurred
                        })),
                    frequentlyFailingQueries: Object.entries(metrics.failedQueries)
                        .sort((a, b) => b[1] - a[1])
                        .slice(0, 10)
                        .map(([query, count]) => ({ query, count })),
                    databaseSize: metrics.sizeHistory.length > 0 
                        ? metrics.sizeHistory[metrics.sizeHistory.length - 1] 
                        : null
                };
            },
            
            // Perform database maintenance
            async performMaintenance() {
                try {
                    logger.info('Starting database maintenance');
                    
                    // Run VACUUM to reclaim space and defragment
                    await db.exec('VACUUM');
                    
                    // Run ANALYZE to update statistics
                    await db.exec('ANALYZE');
                    
                    // Check database integrity
                    const integrityCheck = db.prepare('PRAGMA integrity_check').get();
                    
                    // Prune old metrics
                    await db.exec(`
                        DELETE FROM db_metrics 
                        WHERE recorded_at < datetime('now', '-30 days')
                    `);
                    
                    // Check size after maintenance
                    checkDatabaseSize();
                    
                    logger.info('Database maintenance completed', { integrityCheck });
                    return {
                        success: true,
                        integrityCheck,
                        timestamp: new Date().toISOString()
                    };
                } catch (err) {
                    logger.error('Database maintenance failed', err);
                    return {
                        success: false,
                        error: err.message,
                        timestamp: new Date().toISOString()
                    };
                }
            }
        };

        // Perform initial database size check
        checkDatabaseSize();

        // Return the database instance with queries, helpers and monitoring
        return {
            db,
            queries,
            helpers,
            close() {
                try {
                    // Log final stats before closing
                    logger.info('Database connection closing, final stats:', {
                        queryCount: metrics.queryCount,
                        slowQueryCount: metrics.slowQueries.length,
                        errorCount: Object.keys(metrics.errors).length
                    });
                    
                    db.close();
                } catch (err) {
                    logger.error('Closing database', err);
                    throw err;
                }
            },
            isOpen() {
                return db.open;
            },
            testConnection() {
                try {
                    db.pragma('user_version');
                    return true;
                } catch (err) {
                    logger.error('Testing connection', err);
                    return false;
                }
            },
            getMetrics() {
                return helpers.getMetrics();
            },
            async performMaintenance() {
                return helpers.performMaintenance();
            }
        };
    } catch (err) {
        const errorMessage = err.message || String(err);
        const errorStack = err.stack || '';
        
        if (logger) {
            logger.error('createWALConnection fatal:', { 
                message: errorMessage, 
                stack: errorStack,
                dbPath: dbPath 
            });
        } else {
            console.error('createWALConnection fatal:', errorMessage, errorStack);
        }
        throw err; // Let caller decide whether to exit or retry
    }
}

module.exports = { createWALConnection };