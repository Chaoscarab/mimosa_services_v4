
require('module-alias/register');
const config = require('@config');
const express = require('express');
const http = require('http');
const cors = require('cors');
const helmet = require('helmet');
const compression = require('compression');
const { rateLimit } = require('express-rate-limit');
const cron = require('node-cron');
const { AppLogger } = require('./utilities/winston/winston');
const { getIO, getManager } = require('./socket/ioServer');
const shutdown = require('./utilities/shutdown');
const inviteCallbackRouter = require('./routes/unipile/inviteCallback');

let logger = new AppLogger({...config.winston, logDir: `${config.winston.logDir}/app`});

// Increase max listeners for process to prevent warnings (PM2 and other modules add listeners too)
process.setMaxListeners(20);

// Global error handlers for uncaught exceptions and unhandled rejections
// Only add if not already added (prevent duplicates on hot reload)
const uncaughtExceptionHandler = (error) => {
  if (shutdown.isShuttingDown()) {
    console.error(`[${new Date().toISOString()}] Uncaught Exception during shutdown:`, error);
    return;
  }
  logger.error('Uncaught Exception:', error);
  // In production, you might want to perform cleanup operations
  // before exiting or potentially restart the process
  if (process.env.NODE_ENV === 'production') {
    // Allow logs to be written before exit
    setTimeout(() => {
      process.exit(1);
    }, 1000);
  }
};

const unhandledRejectionHandler = (reason) => {
  if (shutdown.isShuttingDown()) {
    console.error(`[${new Date().toISOString()}] Unhandled Promise Rejection during shutdown:`, reason);
    return;
  }
  logger.error('Unhandled Promise Rejection:', reason);
  // In development, we might want to throw to see the stack trace
  if (process.env.NODE_ENV !== 'production') {
    throw reason;
  }
};

// Remove existing handlers before adding new ones (prevents duplicates)
process.removeListener('uncaughtException', uncaughtExceptionHandler);
process.removeListener('unhandledRejection', unhandledRejectionHandler);

// Add the handlers
process.on('uncaughtException', uncaughtExceptionHandler);
process.on('unhandledRejection', unhandledRejectionHandler);


const { initializeSocketIO } = require('./socket/ioServer');

const app = express();
const server = http.createServer(app);
const port = config.port || 3000;

// Trust proxy settings - IMPORTANT for servers behind nginx/load balancers
// This allows Express to trust X-Forwarded-* headers from the proxy
// Set to true if behind a single proxy, or specify the number of proxies
app.set('trust proxy', true);

// Production security middleware
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'", config.mimosaUrl, config.servicesUrl],
      scriptSrc: ["'self'", "'unsafe-inline'", config.mimosaUrl],
      styleSrc: ["'self'", "'unsafe-inline'", config.mimosaUrl],
      imgSrc: ["'self'", "data:", "https:", config.mimosaUrl, config.servicesUrl],
      connectSrc: ["'self'", config.mimosaUrl, config.servicesUrl],
      fontSrc: ["'self'", "data:", config.mimosaUrl],
      objectSrc: ["'none'"],
      mediaSrc: ["'self'", config.mimosaUrl],
      frameSrc: ["'none'"],
    },
  },
  crossOriginEmbedderPolicy: false, // Allow file uploads
  crossOriginResourcePolicy: { policy: "cross-origin" } // Allow cross-origin resources
}));

// Compression middleware for better performance
app.use(compression());

// Apply middlewares
app.use(express.json({ limit: '10mb' })); // Limit JSON payload size
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// CORS configuration with environment-based origins
app.use(cors({
  origin: config.corsOrigins || [
    'https://mimosamessenger.com',
    'https://services.mimosamessenger.com',
    'http://localhost:3000',
    'http://localhost:3001',
    'http://localhost:3002'
  ],
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-API-KEY', 'X-Workspace-Id', 'x-workspace-id'],
  exposedHeaders: ['Content-Type', 'Authorization', 'X-API-KEY', 'X-Workspace-Id', 'x-workspace-id'],
  credentials: true,
  optionsSuccessStatus: 200 // Some legacy browsers choke on 204
}));

// Workspace extraction middleware
app.use('/api', (req, res, next) => {
  // Skip workspace check for admin and debug endpoints
  if (req.path.startsWith('/admin') || req.path.startsWith('/debug')) {
    return next();
  }
  
  // Extract workspace ID from headers, query params, or implement your logic
  const workspaceId = req.headers['x-workspace-id'] || 
                     req.query.workspaceId || 
                     'default-workspace'; // Fallback or implement proper extraction
  
  if (!workspaceId || workspaceId === 'undefined') {
    return res.status(400).json({ 
      success: false, 
      error: 'Workspace ID is required. Please provide X-Workspace-Id header or workspaceId parameter.' 
    });
  }
  
  req.workspaceId = workspaceId;
  logger.debug('Workspace ID extracted:', workspaceId);
  next();
});

// Apply rate limiting
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: process.env.NODE_ENV === 'production' ? 100 : 1000, // Higher limit in development
  standardHeaders: true, // Return rate limit info in the `RateLimit-*` headers
  legacyHeaders: false, // Disable the `X-RateLimit-*` headers
  message: { success: false, error: 'Too many requests, please try again later.' },
  skip: (req) => process.env.NODE_ENV !== 'production' && 
                 (req.ip === '127.0.0.1' || req.ip === '::1'), // No rate limit for localhost in dev
  // Validate trust proxy setting - required for express-rate-limit with proxies
  validate: {
    trustProxy: false, // Disable validation warning (we know we're behind nginx)
    xForwardedForHeader: false
  }
});

// Apply rate limiting to API routes
app.use('/api', apiLimiter);
app.use('/api/webhooks/unipile', inviteCallbackRouter);

// Import authentication middleware
const { authenticateFetchRequest } = require('./middleware/route-auth-middleware');

// Import routes
const lnpostRouter = require('./routes/lnpost');
const testRouter = require('./routes/test');
const globalTestRouter = require('./routes/globalTest');
const workerNotifyRouter = require('./routes/workerNotify');
const bizdegloRouter = require('./routes/bizdeglo');

// Apply routes under /api path with authentication
app.use('/api/lnPost', authenticateFetchRequest, lnpostRouter);
app.use('/api/worker', authenticateFetchRequest, workerNotifyRouter);
app.use('/api/bizdeglo', bizdegloRouter);
app.use('/api/test', testRouter); // Test routes have their own dev-only middleware
app.use('/api/globalTest', globalTestRouter);
// Import health check utility
const { performHealthChecks } = require('./utilities/health/healthCheck');

// Health check endpoint - doesn't need authentication or rate limiting
app.get('/health', async (req, res) => {
  try {
    const healthcheck = await performHealthChecks(logger);
    
    // Determine HTTP status based on health check status
    let httpStatus = 200;
    if (healthcheck.status === 'warn') {
      httpStatus = 200; // Still operational but with warnings
      logger.warn('Health check passed with warnings');
    } else if (healthcheck.status === 'fail') {
      httpStatus = 503; // Service unavailable
      logger.error('Health check failed');
    } else {
      // Passed successfully
      logger.debug('Health check passed');
    }
    
    res.status(httpStatus).json(healthcheck);
  } catch (error) {
    logger.error('Health check execution error:', error);
    res.status(500).json({
      status: 'error',
      error: 'Health check execution failed',
      timestamp: new Date().toISOString()
    });
  }
});

// CORS and Connection Debug Endpoint
app.get('/api/debug/cors', (req, res) => {
  try {
    logger.info('CORS debug endpoint accessed', {
      ip: req.ip,
      origin: req.get('origin'),
      referer: req.get('referer')
    });

    const debugInfo = {
      success: true,
      timestamp: new Date().toISOString(),
      
      // Server Configuration
      server: {
        type: config.serverType,
        domain: config.serverDomain,
        environment: process.env.NODE_ENV || 'development',
        port: port,
        mimosaUrl: config.mimosaUrl,
        servicesUrl: config.servicesUrl
      },
      
      // CORS Configuration
      cors: {
        allowedOrigins: config.corsOrigins || [],
        allowedMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'],
        allowedHeaders: ['Content-Type', 'Authorization', 'X-API-KEY', 'X-Workspace-Id', 'x-workspace-id'],
        credentialsSupported: true
      },
      
      // Request Information
      request: {
        method: req.method,
        protocol: req.protocol,
        secure: req.secure,
        ip: req.ip,
        ips: req.ips,
        hostname: req.hostname,
        originalUrl: req.originalUrl,
        baseUrl: req.baseUrl,
        path: req.path
      },
      
      // Headers Analysis
      headers: {
        origin: req.get('origin') || null,
        referer: req.get('referer') || null,
        userAgent: req.get('user-agent') || null,
        host: req.get('host') || null,
        connection: req.get('connection') || null,
        acceptLanguage: req.get('accept-language') || null,
        acceptEncoding: req.get('accept-encoding') || null,
        
        // Proxy Headers (important for nginx/load balancer setups)
        xForwardedFor: req.get('x-forwarded-for') || null,
        xForwardedProto: req.get('x-forwarded-proto') || null,
        xForwardedHost: req.get('x-forwarded-host') || null,
        xRealIp: req.get('x-real-ip') || null,
        
        // Custom Headers
        xWorkspaceId: req.get('x-workspace-id') || null,
        xApiKey: req.get('x-api-key') ? '***hidden***' : null,
        authorization: req.get('authorization') ? '***present***' : null
      },
      
      // Trust Proxy Status
      trustProxy: {
        enabled: app.get('trust proxy') ? true : false,
        setting: app.get('trust proxy'),
        detectedIp: req.ip,
        allIps: req.ips
      },
      
      // CORS Validation
      validation: {
        originPresent: !!req.get('origin'),
        originAllowed: config.corsOrigins ? config.corsOrigins.includes(req.get('origin')) : false,
        isPreflightRequest: req.method === 'OPTIONS',
        hasCredentials: req.get('cookie') ? true : false
      },
      
      // Connection Details
      connection: {
        remoteAddress: req.socket.remoteAddress || null,
        remotePort: req.socket.remotePort || null,
        encrypted: req.socket.encrypted || false
      }
    };

    // Add recommendation if origin is not allowed
    if (req.get('origin') && !debugInfo.validation.originAllowed) {
      debugInfo.recommendation = {
        message: 'Origin not in allowed list',
        currentOrigin: req.get('origin'),
        suggestedAction: `Add "${req.get('origin')}" to CORS_ORIGINS environment variable`
      };
    }

    res.json(debugInfo);
  } catch (error) {
    logger.error('CORS debug endpoint error:', error);
    res.status(500).json({
      success: false,
      error: 'Debug endpoint error',
      message: error.message,
      timestamp: new Date().toISOString()
    });
  }
});

// Simple ping endpoint for quick connection testing
app.get('/api/debug/ping', (req, res) => {
  logger.debug('Ping endpoint accessed', {
    ip: req.ip,
    origin: req.get('origin')
  });
  
  res.json({
    success: true,
    message: 'pong',
    timestamp: new Date().toISOString(),
    server: config.serverType,
    origin: req.get('origin') || 'no-origin-header'
  });
});

// MediaAccount Debug Endpoint - Check ID vs ProviderId
app.get('/api/debug/media-account/:accountId', async (req, res) => {
  try {
    const { pool } = require('./utilities/database/postgres/pool');
    const accountId = req.params.accountId;
    
    logger.info('MediaAccount debug endpoint accessed', {
      accountId,
      ip: req.ip,
      origin: req.get('origin')
    });

    const result = await pool.query(
      'SELECT id, "providerId", "workspaceId", provider, name, status, "subscriptionStatus" FROM "MediaAccount" WHERE id = $1 OR "providerId" = $1',
      [accountId]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'MediaAccount not found',
        searchedFor: accountId
      });
    }

    const account = result.rows[0];
    
    res.json({
      success: true,
      account: {
        id: account.id,
        providerId: account.providerId,
        workspaceId: account.workspaceId,
        provider: account.provider,
        name: account.name,
        status: account.status,
        subscriptionStatus: account.subscriptionStatus
      },
      analysis: {
        hasProviderId: !!account.providerId,
        providerIdMatchesId: account.providerId === account.id,
        shouldUseForUnipile: account.providerId || 'MISSING - This is the problem!'
      }
    });
  } catch (error) {
    logger.error('MediaAccount debug endpoint error:', error);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// Socket.IO Debug Endpoint
app.get('/api/debug/socket', (req, res) => {
  try {
    logger.info('Socket debug endpoint accessed', {
      ip: req.ip,
      origin: req.get('origin')
    });

    const io = getIO();
    const manager = getManager();

    if (!io) {
      return res.status(500).json({
        success: false,
        error: 'Socket.IO not initialized',
        timestamp: new Date().toISOString()
      });
    }

    // Collect all connected sockets information
    const namespaces = {};
    
    // Get all namespaces (safely)
    try {
      if (io._nsps) {
        io._nsps.forEach((namespace, name) => {
          const connectedSockets = [];
          if (namespace.sockets) {
            namespace.sockets.forEach((socket) => {
              try {
                connectedSockets.push({
                  connected: socket.connected,
                  workspaceId: socket.workspaceId || 'not set',
                  rooms: socket.rooms ? Array.from(socket.rooms) : [],
                  handshake: socket.handshake ? {
                    address: socket.handshake.address || 'unknown',
                    secure: socket.handshake.secure || false,
                    time: socket.handshake.time || 'unknown',
                    query: socket.handshake.query || {},
                    headers: {
                      origin: socket.handshake.headers?.origin || null,
                      userAgent: socket.handshake.headers?.['user-agent'] || null,
                      referer: socket.handshake.headers?.referer || null
                    }
                  } : {}
                });
              } catch (socketError) {
                logger.warn('Error processing socket:', socketError.message);
              }
            });
          }
          
          namespaces[name] = {
            name: name,
            connectedCount: namespace.sockets?.size || 0,
            sockets: connectedSockets
          };
        });
      }
    } catch (namespaceError) {
      logger.error('Error processing namespaces:', namespaceError.message);
      namespaces['error'] = {
        error: 'Failed to retrieve namespaces',
        message: namespaceError.message
      };
    }

    // Worker Manager Status
    const workerStatus = manager ? {
      initialized: true,
      totalWorkers: manager.processes?.size || 0,
      workerSummary: manager.getStatusSummary ? manager.getStatusSummary() : 'No summary available'
    } : {
      initialized: false,
      error: 'WorkerManager not available'
    };

    // Socket.IO Configuration
    const socketConfig = {
      transports: ['websocket', 'polling'],
      allowedOrigins: config.corsOrigins || [],
      pingTimeout: io.engine?.opts?.pingTimeout || 'not set',
      pingInterval: io.engine?.opts?.pingInterval || 'not set',
      maxHttpBufferSize: io.engine?.opts?.maxHttpBufferSize || 'not set',
      cors: {
        origin: config.corsOrigins || [],
        methods: ['GET', 'POST'],
        credentials: true
      }
    };

    const debugInfo = {
      success: true,
      timestamp: new Date().toISOString(),
      
      // Server Information
      server: {
        type: config.serverType,
        domain: config.serverDomain,
        environment: process.env.NODE_ENV || 'development',
        servicesUrl: config.servicesUrl,
        mimosaUrl: config.mimosaUrl
      },
      
      // Socket.IO Status
      socketIO: {
        initialized: !!io,
        engine: io.engine?.constructor?.name || 'unknown',
        totalConnections: io.engine?.clientsCount || 0,
        namespaces: namespaces,
        configuration: socketConfig
      },
      
      // Worker Status
      workers: workerStatus,
      
      // Connection Health
      health: {
        serverUptime: process.uptime(),
        memoryUsage: process.memoryUsage(),
        timestamp: new Date().toISOString()
      }
    };

    res.json(debugInfo);
  } catch (error) {
    logger.error('Socket debug endpoint error:', {
      message: error.message,
      stack: error.stack,
      name: error.name
    });
    res.status(500).json({
      success: false,
      error: 'Socket debug error',
      message: error.message,
      errorName: error.name,
      stack: process.env.NODE_ENV !== 'production' ? error.stack : undefined,
      timestamp: new Date().toISOString()
    });
  }
});

// Test endpoint for worker initialization (bypasses workspace middleware)
app.post('/admin/test-workers', async (req, res) => {
  // Authentication check
  const apiKey = req.headers['x-api-key'] || req.headers['x-admin-key'];
  if (!apiKey || apiKey !== process.env.ADMIN_API_KEY) {
    logger.warn('Unauthorized attempt to test workers', {
      ip: req.ip,
      userAgent: req.get('User-Agent')
    });
    return res.status(401).json({ 
      success: false, 
      error: 'Unauthorized - Invalid API key' 
    });
  }
  
  try {
    logger.info('🧪 Testing worker initialization via API', {
      ip: req.ip,
      userAgent: req.get('User-Agent')
    });
    
    const startTime = Date.now();
    await initializeWorkerProcesses();
    const duration = Date.now() - startTime;
    
    logger.info(`Worker initialization test completed in ${duration}ms`);
    
    const manager = getManager();
    const summary = manager ? manager.getStatusSummary() : { error: 'Manager not available' };
    
    res.json({
      success: true,
      message: 'Worker initialization completed',
      duration: `${duration}ms`,
      workerSummary: summary,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    logger.error('Worker initialization test failed:', error);
    res.status(500).json({
      success: false,
      error: 'Worker initialization failed',
      details: error.message,
      stack: process.env.NODE_ENV !== 'production' ? error.stack : undefined,
      timestamp: new Date().toISOString()
    });
  }
});

// Handle OPTIONS preflight for admin trigger-daily-process endpoint
app.options('/api/admin/trigger-daily-process', cors());

// API endpoint to manually trigger daily process (for testing/emergency)
app.post('/api/admin/trigger-daily-process', async (req, res) => {
  // Authentication check
  const apiKey = req.headers['x-api-key'] || req.headers['x-admin-key'];
  if (!apiKey || apiKey !== process.env.ADMIN_API_KEY) {
    logger.warn('Unauthorized attempt to trigger daily process', {
      ip: req.ip,
      userAgent: req.get('User-Agent')
    });
    return res.status(401).json({ 
      success: false, 
      error: 'Unauthorized - Invalid API key' 
    });
  }
  
  try {
    logger.info('🔄 Daily process triggered manually via API', {
      ip: req.ip,
      userAgent: req.get('User-Agent')
    });
    
    const startTime = Date.now();
    await runDailyProcess();
    const duration = Date.now() - startTime;
    
    logger.info(`Manual daily process completed in ${duration}ms`);
    
    res.json({
      success: true,
      message: 'Daily process completed successfully',
      duration: `${duration}ms`,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    logger.error('API-triggered daily process failed:', error);
    res.status(500).json({
      success: false,
      error: 'Daily process failed',
      details: process.env.NODE_ENV === 'production' ? 'Internal server error' : error.message,
      timestamp: new Date().toISOString()
    });
  }
});

// Handle OPTIONS preflight for admin test-db endpoint
app.options('/api/admin/test-db', cors());

// API endpoint to test database connection
app.get('/api/admin/test-db', async (req, res) => {
  // Authentication check
  const apiKey = req.headers['x-api-key'] || req.headers['x-admin-key'];
  if (!apiKey || apiKey !== process.env.ADMIN_API_KEY) {
    logger.warn('Unauthorized attempt to test database', {
      ip: req.ip,
      userAgent: req.get('User-Agent')
    });
    return res.status(401).json({ 
      success: false, 
      error: 'Unauthorized - Invalid API key' 
    });
  }
  
  const testResults = {
    timestamp: new Date().toISOString(),
    tests: [],
    poolConfig: null
  };
  
  try {
    // Test 0: Check actual pool configuration
    const actualConfig = config.pg.config;
    testResults.poolConfig = {
      host: actualConfig.host || 'not set',
      port: actualConfig.port || 'not set',
      database: actualConfig.database || 'not set',
      user: actualConfig.user ? 'set' : 'not set',
      password: actualConfig.password ? 'set' : 'not set',
      ssl: actualConfig.ssl ? JSON.stringify(actualConfig.ssl) : 'not set',
      max: actualConfig.max,
      idleTimeoutMillis: actualConfig.idleTimeoutMillis,
      connectionTimeoutMillis: actualConfig.connectionTimeoutMillis
    };
    
    // Test 1: Basic connection test - direct pool query
    logger.info('Testing database connection...');
    const startTime = Date.now();
    
    try {
      // Simple direct query to test connection
      const { pool } = require('./utilities/database/postgres/pool');
      const result = await pool.query('SELECT COUNT(*) as count FROM "MediaAccount"');
      const duration = Date.now() - startTime;
      
      testResults.tests.push({
        test: 'MediaAccount Query',
        status: 'success',
        duration: `${duration}ms`,
        rowCount: result.rows[0].count,
        details: `Successfully connected! Found ${result.rows[0].count} total accounts`
      });
    } catch (error) {
      const duration = Date.now() - startTime;
      testResults.tests.push({
        test: 'MediaAccount Query',
        status: 'failed',
        duration: `${duration}ms`,
        error: error.message,
        stack: error.stack
      });
    }
    
    // Test 2: Check for active accounts
    try {
      const { pool } = require('./utilities/database/postgres/pool');
      const activeResult = await pool.query('SELECT COUNT(*) as count FROM "MediaAccount" WHERE "subscriptionStatus" = $1', ['active']);
      testResults.tests.push({
        test: 'Active Accounts Query',
        status: 'success',
        count: activeResult.rows[0].count,
        details: `Found ${activeResult.rows[0].count} accounts with subscriptionStatus = 'active'`
      });
    } catch (error) {
      testResults.tests.push({
        test: 'Active Accounts Query',
        status: 'failed',
        error: error.message
      });
    }
    
    // Test 3: List all accounts (without sensitive data)
    try {
      const { pool } = require('./utilities/database/postgres/pool');
      const allAccounts = await pool.query('SELECT id, "subscriptionStatus", "processUrl" FROM "MediaAccount" LIMIT 10');
      testResults.tests.push({
        test: 'List All Accounts',
        status: 'success',
        count: allAccounts.rows.length,
        accounts: allAccounts.rows
      });
    } catch (error) {
      testResults.tests.push({
        test: 'List All Accounts',
        status: 'failed',
        error: error.message
      });
    }
    
    // Test 4: Check database configuration
    testResults.config = {
      host: process.env.DB_HOST || 'not set',
      port: process.env.DB_PORT || 'not set',
      database: process.env.DB_NAME || 'not set',
      user: process.env.DB_USER ? 'set' : 'not set',
      password: process.env.DB_PASSWORD ? 'set (hidden)' : 'not set',
      ssl_enabled: process.env.DB_SSL || 'not set',
      ssl_reject_unauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED || 'not set'
    };
    
    // Determine overall status
    const allPassed = testResults.tests.every(t => t.status === 'success');
    
    logger.info('Database test completed', testResults);
    
    res.json({
      success: allPassed,
      message: allPassed ? 'All database tests passed' : 'Some database tests failed',
      ...testResults
    });
    
  } catch (error) {
    logger.error('Database test failed:', error);
    res.status(500).json({
      success: false,
      error: 'Database test failed',
      message: error.message,
      stack: process.env.NODE_ENV !== 'production' ? error.stack : undefined,
      timestamp: new Date().toISOString()
    });
  }
});

initializeSocketIO(server, logger);

// Global error handler middleware (should be last)
// eslint-disable-next-line no-unused-vars
app.use((error, req, res, next) => {
  if (!shutdown.isShuttingDown()) {
    // Log error with minimal request context to avoid circular reference issues
    logger.error('Global error handler:', {
      error: {
        message: error.message,
        stack: error.stack,
        type: error.type,
        statusCode: error.statusCode || error.status
      },
      request: {
        method: req.method,
        url: req.originalUrl,
        ip: req.ip,
        userAgent: req.get('user-agent')
      }
    });
  }
  
  // Handle specific error types
  if (error.type === 'entity.parse.failed') {
    return res.status(400).json({
      success: false,
      error: 'Invalid JSON in request body'
    });
  }
  
  if (error.type === 'entity.too.large') {
    return res.status(413).json({
      success: false,
      error: 'Request payload too large'
    });
  }
  
  // Default error response
  const statusCode = error.statusCode || error.status || 500;
  res.status(statusCode).json({
    success: false,
    error: process.env.NODE_ENV === 'production' 
      ? 'Internal server error' 
      : error.message,
    timestamp: new Date().toISOString()
  });
});

// 404 handler for unmatched routes
app.use((req, res) => {
  if (!shutdown.isShuttingDown()) {
    logger.warn(`404 - Route not found: ${req.method} ${req.originalUrl}`);
  }
  res.status(404).json({
    success: false,
    error: 'Route not found',
    timestamp: new Date().toISOString()
  });
});

// Daily Process Scheduler Functions
function initializeDailyScheduler() {
  // Schedule daily process at midnight (00:00) every day
  // Cron format: second minute hour day month dayOfWeek
  const dailyJob = cron.schedule('0 0 0 * * *', async () => {
    const startTime = Date.now();
    logger.info('🌅 Starting daily process execution');
    
    try {
      // Your daily process logic here
      await runDailyProcess();
      
      const duration = Date.now() - startTime;
      logger.info(`✅ Daily process completed successfully in ${duration}ms`);
      
      // Log to business metrics
      logger.logBusinessEvent('daily_process_completed', true, {
        duration,
        timestamp: new Date().toISOString()
      });
      
    } catch (error) {
      const duration = Date.now() - startTime;
      logger.error('❌ Daily process failed:', error);
      
      // Log failure and send alert
      logger.logBusinessEvent('daily_process_failed', false, {
        duration,
        error: error.message,
        timestamp: new Date().toISOString()
      });
    }
  }, {
    scheduled: false, // Don't start immediately
    timezone: process.env.DAILY_PROCESS_TIMEZONE || 'America/New_York'
  });

  // Optional: Schedule for development testing (every 5 minutes)
  let testJob = null;
  if (process.env.NODE_ENV === 'development' && process.env.ENABLE_DAILY_PROCESS_TEST === 'true') {
    testJob = cron.schedule('0 */5 * * * *', async () => {
      logger.debug('🧪 Development: Running daily process test (every 5 minutes)');
      try {
        await runDailyProcess();
      } catch (error) {
        logger.error('Development daily process test failed:', error);
      }
    }, {
      scheduled: false
    });
    
    testJob.start();
    logger.info('🧪 Development daily process test job started (every 5 minutes)');
  }

  // Start the production daily job only if enabled
  if (process.env.DAILY_PROCESS_ENABLED !== 'false') {
    dailyJob.start();
    logger.info('📅 Daily process scheduler initialized - will run at midnight daily');
  } else {
    logger.info('📅 Daily process scheduler disabled by configuration');
  }
  
  return { dailyJob, testJob };
}

// Your daily process implementation
async function runDailyProcess() {
  logger.info('Executing daily process tasks...');
  
  try {
    // Example: Clean up old logs
    await cleanupOldLogs();
    
    // Example: Generate daily reports
    await generateDailyReports();

    // Example: Initialize worker processes (restart to reload daily tasks)
    await initializeWorkerProcesses(true);
    
    // Example: Perform system maintenance
    await performDailyMaintenance();
    
    logger.info('All daily process tasks completed successfully');
    
  } catch (error) {
    logger.error('Error in daily process execution:', error);
    throw error; // Re-throw to trigger error handling in cron job
  }
}

// Individual task implementations
async function cleanupOldLogs() {
  logger.info('🧹 Starting log cleanup process...');
  
  try {
    const fs = require('fs');
    const path = require('path');
    const logDir = config.winston.logDir || './logs';
    
    if (!fs.existsSync(logDir)) {
      logger.info('Log directory does not exist, skipping cleanup');
      return;
    }

    const files = fs.readdirSync(logDir);
    const thirtyDaysAgo = Date.now() - (30 * 24 * 60 * 60 * 1000);
    let deletedCount = 0;

    for (const file of files) {
      const filePath = path.join(logDir, file);
      const stats = fs.statSync(filePath);
      
      if (stats.mtime.getTime() < thirtyDaysAgo && file.endsWith('.log')) {
        fs.unlinkSync(filePath);
        deletedCount++;
        logger.debug(`Deleted old log file: ${file}`);
      }
    }

    logger.info(`Log cleanup completed - deleted ${deletedCount} old log files`);
  } catch (error) {
    logger.error('Log cleanup failed:', error);
  }
}

async function generateDailyReports() {
  logger.info('📊 Generating daily reports...');
  
  try {
    // Example: Get application statistics
    const stats = {
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      memoryUsage: process.memoryUsage(),
      // Add your own metrics here
      // Example: API call counts, error rates, user activity, etc.
    };

    logger.info('Daily system statistics generated', stats);
    
    // You could save this to a database or send via email
    // await saveStatsToDatabase(stats);
    // await emailDailyReport(stats);
    
  } catch (error) {
    logger.error('Daily report generation failed:', error);
  }
}

async function initializeWorkerProcesses(isScheduledRestart = false) {
  
  console.log(`[${new Date().toISOString()}] ⚙️ Initializing worker processes...`);
  logger.info('⚙️ Initializing worker processes...');
  try {
    const manager = getManager();
    
    if (!manager) {
      const errorMsg = 'WorkerManager not initialized - Socket.IO may not be ready';
      console.error(`[${new Date().toISOString()}] ERROR:`, errorMsg);
      throw new Error(errorMsg);
    }
    
    // Cleanup orphaned test workers from previous server runs
    console.log(`[${new Date().toISOString()}] 🧹 Cleaning up orphaned test workers...`);
    try {
      const cleanupResult = await manager.cleanupOrphanedTestWorkers();
      console.log(`[${new Date().toISOString()}] ✅ Test worker cleanup complete:`, {
        cleaned: cleanupResult.cleaned,
        failed: cleanupResult.failed,
        active: cleanupResult.active
      });
      logger.info('Test worker cleanup complete', cleanupResult);
    } catch (cleanupError) {
      console.error(`[${new Date().toISOString()}] ⚠️  Test worker cleanup failed:`, cleanupError.message);
      logger.error('Test worker cleanup failed (continuing with worker startup):', cleanupError);
      // Continue with worker startup even if cleanup fails
    }
    
    console.log(`[${new Date().toISOString()}] ✅ Worker auto-start is ENABLED`);
    logger.info('Worker auto-start is ENABLED');
    
    // If this is a scheduled restart (midnight), restart workers to reload tasks
    if (isScheduledRestart && manager.processes.size > 0) {
     console.log(`[${new Date().toISOString()}] 🔄 Restarting workers to reload daily tasks...`);
      await manager.restartWorkers({ isDailyRestart: true });
       console.log(`[${new Date().toISOString()}] ✅ Worker processes restarted successfully`);
       logger.info('Worker processes restarted successfully');
     } else {
       console.log(`[${new Date().toISOString()}] Starting workers via manager...`);
       // Start worker processes
       await manager.startWorkers({ isDailyRestart: isScheduledRestart === true });
       console.log(`[${new Date().toISOString()}] ✅ Worker processes initialized successfully`);
       logger.info('Worker processes initialized successfully');
     }
  } catch (error) {
    console.error(`[${new Date().toISOString()}] ❌ Failed to initialize worker processes:`, error.message);
    logger.error('Failed to initialize worker processes:', error);
    throw error; // Re-throw to prevent silent failures
  }
}

async function performDailyMaintenance() {
  logger.info('🔧 Performing daily maintenance tasks...');
  
  try {
    // Example maintenance tasks:
    
    // 1. Check system health
    const { performHealthChecks } = require('./utilities/health/healthCheck');
    const healthStatus = await performHealthChecks(logger);
    logger.info('Daily health check completed', { status: healthStatus.status });
    
    // 2. Clear temporary files
    await clearTempFiles();
    
    // 3. Update system caches
    await refreshSystemCaches();
    
    logger.info('Daily maintenance tasks completed');
    
  } catch (error) {
    logger.error('Daily maintenance failed:', error);
  }
}

async function clearTempFiles() {
  logger.debug('Clearing temporary files...');
  // Implementation for clearing temp files
  // Example: clean uploads folder, clear cache directories, etc.
}

async function refreshSystemCaches() {
  logger.debug('Refreshing system caches...');
  // Implementation for cache refresh
  // Example: clear Redis cache, refresh configuration cache, etc.
}

// Initialize the daily scheduler
let schedulerJobs = null;

// Graceful shutdown handling
const gracefulShutdown = async (signal) => {
  // Set shutdown flag FIRST to prevent any new logging to Winston
  shutdown.setShuttingDown(true);
  
  // Use console.log instead of logger during shutdown to avoid writing to closed streams
  console.log(`[${new Date().toISOString()}] Received ${signal}. Starting graceful shutdown...`);
  
  // Stop cron jobs
  if (schedulerJobs) {
    if (schedulerJobs.dailyJob) {
      schedulerJobs.dailyJob.stop();
      console.log(`[${new Date().toISOString()}] Daily scheduler stopped`);
    }
    if (schedulerJobs.testJob) {
      schedulerJobs.testJob.stop();
      console.log(`[${new Date().toISOString()}] Test scheduler stopped`);
    }
  }
  
  // Shutdown all worker processes gracefully
  try {
    const manager = getManager();
    if (manager) {
      console.log(`[${new Date().toISOString()}] Shutting down all worker processes...`);
      await manager.shutdownAllWorkers();
      console.log(`[${new Date().toISOString()}] All workers shut down successfully`);
    }
  } catch (error) {
    console.error(`[${new Date().toISOString()}] Error shutting down workers:`, error);
  }
  
  server.close(() => {
    console.log(`[${new Date().toISOString()}] HTTP server closed.`);
    
    // Close database connections, redis connections, etc.
    // Add your cleanup logic here
    
    process.exit(0);
  });
  
  // Force close after 30 seconds
  setTimeout(() => {
    console.error(`[${new Date().toISOString()}] Could not close connections in time, forcefully shutting down`);
    process.exit(1);
  }, 30000);
};

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

server.listen(port, () => {
  logger.info(`🚀 Mimosa Services v3 listening on port ${port}`);
  logger.info(`📊 Environment: ${process.env.NODE_ENV || 'development'}`);
  logger.info(`�️  Server Type: ${config.serverType}`);
  logger.info(`🌐 Server Domain: ${config.serverDomain}`);
  logger.info(`�🔗 Health check: http://localhost:${port}/health`);
  
  // Log CORS configuration
  logger.info(`🔒 CORS Origins Allowed:`);
  config.corsOrigins.forEach(origin => {
    logger.info(`   - ${origin}`);
  });
  
  // Log app and services URLs
  logger.info(`📱 Main App URL: ${config.mimosaUrl}`);
  logger.info(`⚙️  Services URL: ${config.servicesUrl}`);
  
  if (config.serverType === 'services') {
    logger.info(`🔄 Ready to accept requests from ${config.mimosaUrl}`);
  } else if (config.serverType === 'app') {
    logger.info(`🔄 Connecting to services at ${config.servicesUrl}`);
  }
  
  // Load environment variables count for verification
  const envVarsLoaded = Object.keys(process.env).filter(key => 
    !key.startsWith('npm_') && 
    !key.startsWith('NODE_') && 
    key !== 'PATH' &&
    key !== 'PWD'
  ).length;
  logger.info(`✅ Loaded ${envVarsLoaded} environment variables`);

  
  // Initialize the daily scheduler after server starts
  try {
    schedulerJobs = initializeDailyScheduler();
    logger.info('📅 Daily process scheduler initialized successfully');
  } catch (error) {
    logger.error('Failed to initialize daily scheduler:', error);
  }

  // Auto-start worker processes on server initialization
  console.log(`[${new Date().toISOString()}] 🚀 Auto-starting worker processes...`);
  initializeWorkerProcesses()
    .then(() => {
      console.log(`[${new Date().toISOString()}] ✅ Server fully initialized with all worker processes running`);
      logger.info('✅ Server fully initialized with all worker processes running');
    })
    .catch((error) => {
      console.error(`[${new Date().toISOString()}] ⚠️  Server started but worker initialization failed:`, error.message);
      logger.error('⚠️  Server started but worker initialization failed:', error);
      logger.error('Workers can be manually started via /api/admin/test-workers endpoint');
    });
});

