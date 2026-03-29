const jwt = require('jsonwebtoken');
const config = require('@config');
const { AppLogger } = require('../utilities/winston/winston');
const { rawQuery } = require('../utilities/database/postgres/queries/CorePgCRUD');

const JWT_SECRET = config.jwt?.secret || process.env.JWT_SECRET;
const JWT_ISSUER = config.jwt?.issuer || 'mimosa-services';
const JWT_AUDIENCE = config.jwt?.audience || 'api-client';

// Initialize logger for route authentication
const authLogger = new AppLogger({
  ...config.winston, 
  logDir: `${config.winston.logDir}/middleware`
});

// Custom Route Authentication Error class
class RouteAuthError extends Error {
  constructor(message, code = 'AUTH_ERROR', statusCode = 401) {
    super(message);
    this.name = 'RouteAuthError';
    this.code = code;
    this.statusCode = statusCode;
    // Maintain proper stack trace
    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, RouteAuthError);
    }
  }
}

async function authenticateFetchRequest(req, res, next) {
  // Skip authentication for OPTIONS preflight requests
  if (req.method === 'OPTIONS') {
    return next();
  }
  
  const startTime = Date.now();
  const clientIP = req.ip || req.connection.remoteAddress;
  
  try {
    // Get token from multiple possible locations
    const token = req.headers['x-api-key'] || 
                 req.headers.authorization?.replace('Bearer ', '') ||
                 req.query.token;
                 
    if (!token) {
      authLogger.warn('No token provided for route authentication', {
        clientIP,
        path: req.path,
        method: req.method
      });
      return res.status(401).json({ 
        success: false,
        error: 'Authentication token required' 
      });
    }

    // Verify JWT token with flexible options (same as socket auth)
    const verifyOptions = {
      maxAge: '24h',
      clockTolerance: 30
    };
    
    // Only add issuer/audience if they're configured and not default values
    if (JWT_ISSUER && JWT_ISSUER !== 'mimosa-services') {
      verifyOptions.issuer = JWT_ISSUER;
    }
    if (JWT_AUDIENCE && JWT_AUDIENCE !== 'api-client') {
      verifyOptions.audience = JWT_AUDIENCE;
    }
    
    const decoded = jwt.verify(token, JWT_SECRET, verifyOptions);

    // Validate required fields
    if (!decoded.userId) {
      throw new RouteAuthError('Missing user ID in token', 'INVALID_TOKEN');
    }

    // Resolve workspaceId: prefer token, fall back to X-Workspace-Id header
    let workspaceId = decoded.workspaceId || req.workspaceId || req.headers['x-workspace-id'];

    if (!workspaceId || workspaceId === 'default-workspace') {
      throw new RouteAuthError('Missing workspace ID', 'INVALID_TOKEN');
    }

    // Verify user has access to this workspace (org member or workspace user)
    const accessQuery = {
      text: `SELECT w.id FROM "Workspace" w
             LEFT JOIN "OrganizationMember" om ON om."organizationId" = w."organizationId" AND om."userId" = $1
             LEFT JOIN "_WorkspaceUsers" wu ON wu."B" = w.id AND wu."A" = $1
             WHERE w.id = $2 AND (om."userId" IS NOT NULL OR wu."A" IS NOT NULL)
             LIMIT 1`,
      values: [decoded.userId, workspaceId]
    };
    const accessResult = await rawQuery(accessQuery, authLogger);

    if (!accessResult?.success || !accessResult.data?.length) {
      throw new RouteAuthError('Access denied to this workspace', 'WORKSPACE_ACCESS_DENIED', 403);
    }

    // Attach user info to the request object
    req.userId = decoded.userId;
    req.userEmail = decoded.userEmail || null;
    req.workspaceId = workspaceId;
    req.workspaceName = decoded.workspaceName || null;
    req.accountId = decoded.accountId || null;
    req.accountProvider = decoded.accountProvider || null;
    req.permissions = Array.isArray(decoded.permissions) ? decoded.permissions : [];
    req.userRole = decoded.role || 'user';
    req.tokenIssued = new Date(decoded.iat * 1000);

    const duration = Date.now() - startTime;
    authLogger.debug('Route authentication successful', {
      userId: decoded.userId,
      workspaceId: decoded.workspaceId,
      path: req.path,
      method: req.method,
      clientIP,
      duration: `${duration}ms`
    });

    next();
    
  } catch (error) {
    const duration = Date.now() - startTime;
    let errorMessage = 'Authentication failed';
    let errorCode = 'AUTH_FAILED';
    let statusCode = 401;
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
    } else if (error instanceof RouteAuthError) {
      errorMessage = error.message;
      errorCode = error.code;
      statusCode = error.statusCode;
      logLevel = 'warn';
    }

    authLogger[logLevel]('Route authentication error', {
      error: error.message,
      errorName: error.name,
      errorCode,
      path: req.path,
      method: req.method,
      clientIP,
      duration: `${duration}ms`
    });

    return res.status(statusCode).json({ 
      success: false,
      error: errorMessage,
      code: errorCode
    });
  }
}

// Optional: Create route-specific permission middleware
function requirePermission(permission) {
  return (req, res, next) => {
    // If no permissions are set on the token, allow access (backward compatibility)
    if (!req.permissions || req.permissions.length === 0) {
      authLogger.debug('No permissions required - token has no permission restrictions', {
        userId: req.userId,
        path: req.path,
        requiredPermission: permission
      });
      return next();
    }
    
    // Check if user has the required permission
    if (!req.permissions.includes(permission)) {
      authLogger.warn('Permission denied', {
        userId: req.userId,
        workspaceId: req.workspaceId,
        path: req.path,
        requiredPermission: permission,
        userPermissions: req.permissions
      });
      return res.status(403).json({ 
        success: false,
        error: `Insufficient permissions. Required: ${permission}`,
        code: 'PERMISSION_DENIED'
      });
    }
    
    authLogger.debug('Permission check passed', {
      userId: req.userId,
      permission,
      path: req.path
    });
    
    next();
  };
}

// Optional: Require multiple permissions (user must have ALL)
function requirePermissions(...permissions) {
  return (req, res, next) => {
    // If no permissions are set on the token, allow access (backward compatibility)
    if (!req.permissions || req.permissions.length === 0) {
      return next();
    }
    
    const missingPermissions = permissions.filter(p => !req.permissions.includes(p));
    
    if (missingPermissions.length > 0) {
      authLogger.warn('Multiple permissions denied', {
        userId: req.userId,
        workspaceId: req.workspaceId,
        path: req.path,
        requiredPermissions: permissions,
        missingPermissions,
        userPermissions: req.permissions
      });
      return res.status(403).json({ 
        success: false,
        error: `Insufficient permissions. Required: ${permissions.join(', ')}`,
        code: 'PERMISSION_DENIED',
        missingPermissions
      });
    }
    
    next();
  };
}

// Optional: Require any one of multiple permissions (user must have AT LEAST ONE)
function requireAnyPermission(...permissions) {
  return (req, res, next) => {
    // If no permissions are set on the token, allow access (backward compatibility)
    if (!req.permissions || req.permissions.length === 0) {
      return next();
    }
    
    const hasPermission = permissions.some(p => req.permissions.includes(p));
    
    if (!hasPermission) {
      authLogger.warn('No matching permissions found', {
        userId: req.userId,
        workspaceId: req.workspaceId,
        path: req.path,
        requiredPermissions: permissions,
        userPermissions: req.permissions
      });
      return res.status(403).json({ 
        success: false,
        error: `Insufficient permissions. Required one of: ${permissions.join(', ')}`,
        code: 'PERMISSION_DENIED'
      });
    }
    
    next();
  };
}

// Middleware to ensure request is for user's own workspace
function requireWorkspaceAccess(req, res, next) {
  const requestedWorkspaceId = req.params.workspaceId || req.body.workspaceId || req.query.workspaceId;
  
  if (!requestedWorkspaceId) {
    return res.status(400).json({
      success: false,
      error: 'Workspace ID is required',
      code: 'MISSING_WORKSPACE_ID'
    });
  }
  
  if (requestedWorkspaceId !== req.workspaceId) {
    authLogger.warn('Workspace access denied', {
      userId: req.userId,
      userWorkspaceId: req.workspaceId,
      requestedWorkspaceId,
      path: req.path
    });
    return res.status(403).json({
      success: false,
      error: 'Access denied to this workspace',
      code: 'WORKSPACE_ACCESS_DENIED'
    });
  }
  
  next();
}

module.exports = { 
  authenticateFetchRequest, 
  requirePermission,
  requirePermissions,
  requireAnyPermission,
  requireWorkspaceAccess,
  RouteAuthError
};