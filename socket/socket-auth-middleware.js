
const jwt = require('jsonwebtoken');
const config = require('@config');
const { AppLogger } = require('../utilities/winston/winston');

// Custom Socket Authentication Error class
class SocketAuthError extends Error {
  constructor(message, code = 'AUTH_ERROR') {
    super(message);
    this.name = 'SocketAuthError';
    this.code = code;
    // Maintain proper stack trace
    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, SocketAuthError);
    }
  }
}

// Initialize logger for authentication
const authLogger = new AppLogger({
  ...config.winston, 
  logDir: `${config.winston.logDir}/socket`
});

const JWT_SECRET = config.jwt?.secret || process.env.JWT_SECRET;
const JWT_ISSUER = config.jwt?.issuer || 'mimosa-services';
const JWT_AUDIENCE = config.jwt?.audience || 'socket-client';

// Token cache for performance (simple in-memory cache)
const tokenCache = new Map();
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes
const MAX_CACHE_SIZE = 1000;

// Rate limiting for authentication attempts
const authAttempts = new Map();
const MAX_AUTH_ATTEMPTS = 5;
const AUTH_WINDOW_MS = 15 * 60 * 1000; // 15 minutes

/**
 * Clean up expired cache entries and auth attempts
 */
function cleanupCache() {
  const now = Date.now();
  
  // Clean token cache
  for (const [key, entry] of tokenCache.entries()) {
    if (now - entry.timestamp > CACHE_TTL) {
      tokenCache.delete(key);
    }
  }
  
  // Clean auth attempts
  for (const [ip, attempts] of authAttempts.entries()) {
    const recentAttempts = attempts.filter(time => now - time < AUTH_WINDOW_MS);
    if (recentAttempts.length === 0) {
      authAttempts.delete(ip);
    } else {
      authAttempts.set(ip, recentAttempts);
    }
  }
}

// Run cleanup every 5 minutes
setInterval(cleanupCache, 5 * 60 * 1000);

/**
 * Production-ready socket authentication middleware
 * @param {Object} socket - Socket.IO socket instance
 * @param {Function} next - Callback function
 */
function authenticateSocket(socket, next) {
  const startTime = Date.now();
  const clientIP = socket.handshake.address;
  const userAgent = socket.handshake.headers['user-agent'];
  
  try {
    // Check rate limiting for this IP
    const attempts = authAttempts.get(clientIP) || [];
    const recentAttempts = attempts.filter(time => Date.now() - time < AUTH_WINDOW_MS);
    
    if (recentAttempts.length >= MAX_AUTH_ATTEMPTS) {
      authLogger.warn('Authentication rate limit exceeded', {
        clientIP: clientIP,
        attempts: recentAttempts.length,
        socketId: socket.id
      });
      return next(new SocketAuthError('Too many authentication attempts', 'RATE_LIMIT'));
    }

    // Get token from multiple possible locations
    const token = socket.handshake.auth.token || 
                 socket.handshake.query.token ||
                 socket.handshake.headers.authorization?.replace('Bearer ', '');

    if (!token) {
      recordAuthAttempt(clientIP);
      authLogger.warn('No token provided', {
        clientIP: clientIP,
        socketId: socket.id,
        userAgent: userAgent
      });
      return next(new SocketAuthError('Authentication token required', 'NO_TOKEN'));
    }

    // Check token cache first for performance
    const cacheKey = `${token.substring(0, 20)}...`; // Use partial token for cache key
    const cachedAuth = tokenCache.get(cacheKey);
    
    if (cachedAuth && (Date.now() - cachedAuth.timestamp) < CACHE_TTL) {
      attachUserToSocket(socket, cachedAuth.decoded);
      authLogger.debug('Authentication from cache', {
        userId: cachedAuth.decoded.userId,
        socketId: socket.id,
        duration: `${Date.now() - startTime}ms`
      });
      return next();
    }

    // Verify JWT token with comprehensive options
    // Make verification options optional to support tokens without issuer/audience
    const verifyOptions = {
      maxAge: '24h', // Token max age
      clockTolerance: 30 // 30 seconds clock tolerance
    };
    
    // Only add issuer/audience if they're configured
    if (JWT_ISSUER && JWT_ISSUER !== 'mimosa-services') {
      verifyOptions.issuer = JWT_ISSUER;
    }
    if (JWT_AUDIENCE && JWT_AUDIENCE !== 'socket-client') {
      verifyOptions.audience = JWT_AUDIENCE;
    }
    
    const decoded = jwt.verify(token, JWT_SECRET, verifyOptions);

    // Comprehensive token validation
    const validationResult = validateToken(decoded, socket);
    if (!validationResult.valid) {
      recordAuthAttempt(clientIP);
      authLogger.warn('Token validation failed', {
        reason: validationResult.reason,
        clientIP: clientIP,
        socketId: socket.id,
        tokenSub: decoded.sub || decoded.userId || 'unknown'
      });
      return next(new SocketAuthError(validationResult.reason, 'INVALID_TOKEN'));
    }

    // Cache successful authentication (manage cache size)
    if (tokenCache.size >= MAX_CACHE_SIZE) {
      const oldestEntry = tokenCache.keys().next().value;
      tokenCache.delete(oldestEntry);
    }
    
    tokenCache.set(cacheKey, {
      decoded: decoded,
      timestamp: Date.now()
    });

    // Attach user information to socket
    attachUserToSocket(socket, decoded);

    authLogger.info('Socket authentication successful', {
      userId: decoded.userId,
      workspaceId: decoded.workspaceId,
      socketId: socket.id,
      clientIP: clientIP,
      duration: `${Date.now() - startTime}ms`,
      permissions: decoded.permissions
    });

    next();
    
  } catch (error) {
    recordAuthAttempt(clientIP);
    
    let errorMessage = 'Authentication failed';
    let errorCode = 'AUTH_FAILED';
    let logLevel = 'error';
    
    // Handle specific JWT errors
    if (error.name === 'TokenExpiredError') {
      errorMessage = 'Token expired';
      errorCode = 'TOKEN_EXPIRED';
      logLevel = 'warn';
    } else if (error.name === 'JsonWebTokenError') {
      errorMessage = 'Invalid token';
      errorCode = 'INVALID_JWT';
      logLevel = 'warn';
    } else if (error.name === 'NotBeforeError') {
      errorMessage = 'Token not active yet';
      errorCode = 'TOKEN_NOT_ACTIVE';
      logLevel = 'warn';
    }

    authLogger[logLevel]('Socket authentication error', {
      error: error.message,
      errorName: error.name,
      clientIP: clientIP,
      socketId: socket.id,
      userAgent: userAgent,
      duration: `${Date.now() - startTime}ms`
    });

    next(new SocketAuthError(errorMessage, errorCode));
  }
}

/**
 * Validate decoded token for business rules
 * @param {Object} decoded - Decoded JWT payload
 * @returns {Object} - Validation result
 */
function validateToken(decoded) {
  // Check required fields
  if (!decoded.userId) {
    return { valid: false, reason: 'Missing user ID in token' };
  }

  // workspaceId is optional - the main page is not workspace-specific
  // Workspace validation happens at the handler level using payload data

  // Token purpose and permissions are optional
  // If purpose is specified, validate it
  if (decoded.purpose && decoded.purpose !== 'socket_auth') {
    return { valid: false, reason: 'Invalid token purpose' };
  }

  // Permissions are optional - if not present, allow access
  // This supports tokens generated without explicit permissions
  if (decoded.permissions) {
    if (!Array.isArray(decoded.permissions)) {
      return { valid: false, reason: 'Invalid permissions format' };
    }
    // If permissions array exists but doesn't include required permissions, check if it's empty (allow all)
    if (decoded.permissions.length > 0) {
      const hasRequiredPermission = decoded.permissions.includes('process_status') || 
                                     decoded.permissions.includes('worker_control');
      if (!hasRequiredPermission) {
        return { valid: false, reason: 'Insufficient permissions for socket access' };
      }
    }
  }

  // Check token age (additional validation beyond JWT exp)
  const tokenAge = Date.now() - (decoded.iat * 1000);
  const maxTokenAge = 24 * 60 * 60 * 1000; // 24 hours
  
  if (tokenAge > maxTokenAge) {
    return { valid: false, reason: 'Token too old' };
  }

  // Validate workspace ID format only if present
  if (decoded.workspaceId && decoded.workspaceId.length < 3) {
    return { valid: false, reason: 'Invalid workspace ID format' };
  }

  return { valid: true };
}

/**
 * Attach user information to socket with sanitization
 * @param {Object} socket - Socket instance
 * @param {Object} decoded - Decoded token payload
 */
function attachUserToSocket(socket, decoded) {
  // Sanitize and attach user data
  socket.userId = String(decoded.userId).substring(0, 100); // Limit length
  socket.workspaceId = decoded.workspaceId ? String(decoded.workspaceId).substring(0, 100) : null;
  socket.permissions = Array.isArray(decoded.permissions) ? decoded.permissions : [];
  socket.userRole = decoded.role || 'user';
  socket.userEmail = decoded.userEmail || null;
  socket.accountId = decoded.accountId || null;
  socket.accountProvider = decoded.accountProvider || null;
  socket.tokenIssued = new Date(decoded.iat * 1000);
  
  // Add connection metadata
  socket.connectedAt = new Date();
  socket.lastActivity = new Date();
}

/**
 * Record authentication attempt for rate limiting
 * @param {string} clientIP - Client IP address
 */
function recordAuthAttempt(clientIP) {
  const attempts = authAttempts.get(clientIP) || [];
  attempts.push(Date.now());
  authAttempts.set(clientIP, attempts);
}

/**
 * Get authentication statistics for monitoring
 * @returns {Object} - Authentication statistics
 */
function getAuthStats() {
  return {
    cachedTokens: tokenCache.size,
    authAttempts: authAttempts.size,
    totalAuthAttempts: Array.from(authAttempts.values())
      .reduce((total, attempts) => total + attempts.length, 0)
  };
}

module.exports = { 
  authenticateSocket,
  getAuthStats,
  cleanupCache
};