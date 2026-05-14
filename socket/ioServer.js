const socketIo = require('socket.io');
const config = require('@config');
const { authenticateSocket } = require('./socket-auth-middleware');
const WorkerManager = require('../worker_classes/workerManager');
const { AppLogger } = require('../utilities/winston/winston');
const shutdownState = require('../utilities/shutdown');
const { rawQuery } = require('../utilities/database/postgres/queries/CorePgCRUD');
const Anthropic = require('@anthropic-ai/sdk');
const { analyzeProfile } = require('../chatbot/llm/profileAnalyzer');
const { rankPostsByRelevance } = require('../worker_classes/utilities/llm/postRelevanceRanker');
const { generateTestComment } = require('../worker_classes/utilities/llm/testCommentGenerator');
const { suggestPostSearchParams, selectEntities } = require('../worker_classes/utilities/llm/postSearchSuggester');
const { ratePostsForSeries, filterAndDeduplicate } = require('../worker_classes/utilities/llm/seriesPostRanker');
const { performClassicPostSearch } = require('../worker_classes/utilities/fetch_requests/performClassicPostSearch');

// Lazy-initialized Anthropic client — deferred until first use so env vars
// are guaranteed to be loaded by the config system.
let _anthropicClient = null;
function getAnthropicClient() {
  if (!_anthropicClient) {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) {
      throw new Error('ANTHROPIC_API_KEY environment variable is not set');
    }
    _anthropicClient = new Anthropic({ apiKey });
  }
  return _anthropicClient;
}

// Production constants
const SOCKET_TIMEOUT = 30000; // 30 seconds
const MAX_CONNECTIONS_PER_IP = 50; // Prevent DoS
const CONNECTION_THROTTLE_MS = 100; // Rate limit connections
const HEARTBEAT_INTERVAL = 25000; // 25 seconds
const HEARTBEAT_TIMEOUT = 60000; // 1 minute

let logger = new AppLogger({...config.winston, logDir: `${config.winston.logDir}/socket`});

let io;
let manager;
let connectionCounts = new Map(); // Track connections per IP for DoS protection
let heartbeatIntervals = new Map(); // Track heartbeat intervals per socket

/**
 * Query all workspaces a user belongs to and their media accounts.
 * Uses the Prisma implicit _WorkspaceUsers join table.
 * @param {string} userId 
 * @param {Object} socketLogger 
 * @returns {Object} { workspaceIds: string[], mediaAccountIds: string[], workspaceAccountMap: Map }
 */
async function getUserWorkspacesAndAccounts(userId, socketLogger) {
  const workspaceIds = [];
  const mediaAccountIds = [];
  const workspaceAccountMap = new Map(); // workspaceId -> [mediaAccountId, ...]

  try {
    // Get all workspace IDs for this user (org member or workspace user)
    const workspaceQuery = {
      text: `SELECT DISTINCT w.id FROM "Workspace" w
             LEFT JOIN "OrganizationMember" om ON om."organizationId" = w."organizationId" AND om."userId" = $1
             LEFT JOIN "_WorkspaceUsers" wu ON wu."B" = w.id AND wu."A" = $1
             WHERE om."userId" IS NOT NULL OR wu."A" IS NOT NULL`,
      values: [userId]
    };
    const wsResult = await rawQuery(workspaceQuery, socketLogger);

    if (wsResult?.success && wsResult.data?.length > 0) {
      for (const row of wsResult.data) {
        workspaceIds.push(row.id);
      }

      // Get all media accounts for those workspaces
      const placeholders = workspaceIds.map((_, i) => `$${i + 1}`).join(', ');
      const accountQuery = {
        text: `SELECT id, "workspaceId" FROM "MediaAccount" WHERE "workspaceId" IN (${placeholders})`,
        values: workspaceIds
      };
      const accResult = await rawQuery(accountQuery, socketLogger);

      if (accResult?.success && accResult.data?.length > 0) {
        for (const row of accResult.data) {
          mediaAccountIds.push(row.id);
          if (!workspaceAccountMap.has(row.workspaceId)) {
            workspaceAccountMap.set(row.workspaceId, []);
          }
          workspaceAccountMap.get(row.workspaceId).push(row.id);
        }
      }
    }
  } catch (error) {
    socketLogger.error('Failed to fetch user workspaces and accounts', {
      userId,
      error: error.message
    });
  }

  return { workspaceIds, mediaAccountIds, workspaceAccountMap };
}



function initializeSocketIO(server, customLogger) {
  // Use provided logger or the default one
  const socketLogger = customLogger || logger;

  // Production-ready Socket.IO configuration
  io = socketIo(server, {
    // CORS Configuration - Environment-based origins from config
    cors: {
      origin: config.corsOrigins || [
        'https://mimosamessenger.com',
        'https://services.mimosamessenger.com',
        'http://localhost:3000',
        'http://localhost:3001',
        'http://localhost:3002'
      ],
      methods: ["GET", "POST"],
      credentials: true,
      allowedHeaders: ["X-Workspace-Id", "Authorization", "Content-Type"]
    },
    
    // Connection limits and timeouts
    connectionStateRecovery: {
      maxDisconnectionDuration: 2 * 60 * 1000, // 2 minutes
      skipMiddlewares: true,
    },
    
    // Transport configuration
    transports: ['websocket', 'polling'],
    upgradeTimeout: 10000,
    pingTimeout: HEARTBEAT_TIMEOUT,
    pingInterval: HEARTBEAT_INTERVAL,
    
    // Security settings
    serveClient: false, // Don't serve client files (security)
    allowEIO3: false,   // Disable old engine.io versions
    
    // Performance settings
    maxHttpBufferSize: 1e6, // 1MB buffer limit
    httpCompression: true,
    
    // Additional security headers
    allowRequest: (req, callback) => {
      // Rate limiting per IP
      const clientIP = req.socket.remoteAddress;
      const currentConnections = connectionCounts.get(clientIP) || 0;
      
      if (currentConnections >= MAX_CONNECTIONS_PER_IP) {
        socketLogger.warn(`Connection rejected - too many connections from IP: ${clientIP}`);
        return callback('Too many connections from this IP', false);
      }
      
      callback(null, true);
    }
  });
  
  // Create WorkerManager instance with the io object
  manager = new WorkerManager(io);
  
  // Connection throttling middleware
  io.use((socket, next) => {
    const now = Date.now();
    
    // Check if this IP connected too recently
    const lastConnection = socket.handshake.headers['x-last-connection'];
    if (lastConnection && (now - parseInt(lastConnection)) < CONNECTION_THROTTLE_MS) {
      return next(new Error('Connection too frequent'));
    }
    
    next();
  });
  
  // Apply authentication middleware with enhanced error handling
  io.use((socket, next) => {
    try {
      authenticateSocket(socket, (error) => {
        if (error) {
          // Ensure error is a proper Error object
          const authError = error instanceof Error ? error : new Error(String(error));
          
          socketLogger.error('Socket authentication failed:', {
            socketId: socket.id,
            clientIP: socket.handshake.address,
            userAgent: socket.handshake.headers['user-agent'],
            error: authError.message,
            errorCode: authError.code || 'UNKNOWN'
          });
          return next(authError);
        }
        
        // Log successful authentication
        socketLogger.info('Socket authenticated successfully:', {
          socketId: socket.id,
          userId: socket.userId,
          clientIP: socket.handshake.address
        });
        
        next();
      });
    } catch (error) {
      socketLogger.error('Authentication middleware error:', {
        error: error.message,
        stack: error.stack
      });
      const systemError = new Error('Authentication system error');
      systemError.code = 'SYSTEM_ERROR';
      next(systemError);
    }
  });

  // Handle socket connections with production-ready features
  io.on('connection', async (socket) => {
    const clientIP = socket.handshake.address;
    const connectTime = new Date().toISOString();
    
    // Update connection count for DoS protection
    const currentCount = connectionCounts.get(clientIP) || 0;
    connectionCounts.set(clientIP, currentCount + 1);
    
    socketLogger.info(`User connected - Production logging`, {
      userId: socket.userId,
      socketId: socket.id,
      clientIP: clientIP,
      userAgent: socket.handshake.headers['user-agent'],
      connectTime: connectTime,
      totalConnections: io.engine.clientsCount
    });
    
    // Set socket timeout
    socket.timeout(SOCKET_TIMEOUT);
    
    // Fetch user's workspaces and media accounts from DB, then join rooms
    try {
      const { workspaceIds, mediaAccountIds, workspaceAccountMap } = await getUserWorkspacesAndAccounts(socket.userId, socketLogger);

      // Store on socket for permission checks in handlers
      socket.workspaceIds = workspaceIds;
      socket.mediaAccountIds = mediaAccountIds;
      socket.workspaceAccountMap = workspaceAccountMap;

      // Grant permissions based on workspace membership
      // If the user belongs to any workspace, they can view status and control workers
      if (workspaceIds.length > 0) {
        socket.permissions = ['process_status', 'worker_control'];
      }

      const userRoom = `user_${socket.userId}`;
      socket.join(userRoom);

      // Join a room for each workspace
      for (const wsId of workspaceIds) {
        socket.join(`workspace_${wsId}`);
      }

      // Join a room for each media account
      for (const maId of mediaAccountIds) {
        socket.join(`account_${maId}`);
      }

      socketLogger.info(`Socket joined rooms`, {
        userId: socket.userId,
        socketId: socket.id,
        userRoom,
        workspaceRooms: workspaceIds.length,
        accountRooms: mediaAccountIds.length
      });
      
      // Send connection success with user info
      socket.emit('connectionEstablished', {
        socketId: socket.id,
        userId: socket.userId,
        serverTime: connectTime,
        permissions: socket.permissions,
        workspaceIds,
        mediaAccountIds
      });
      
    } catch (error) {
      socketLogger.error('Error joining socket rooms:', error);
      socket.disconnect(true);
      return;
    }

    // Set up heartbeat monitoring
    const heartbeatInterval = setInterval(() => {
      socket.emit('ping', { timestamp: Date.now() });
    }, HEARTBEAT_INTERVAL);
    
    heartbeatIntervals.set(socket.id, heartbeatInterval);

    const emitWorkerEvent = (type, targetId, data = {}) => {
      socket.emit('worker:event', {
        mediaAccount: String(targetId),
        id: String(targetId),
        type,
        data,
        timestamp: new Date().toISOString()
      });
    };

    const emitWorkerError = (targetId, message, code = 'WORKER_EVENT_ERROR') => {
      emitWorkerEvent('error', targetId, { message, code });
    };

    const normalizeWorkerEnvelope = (payload = {}, fallbackType = null) => {
      const payloadData = (payload && typeof payload.data === 'object' && !Array.isArray(payload.data))
        ? payload.data
        : {};

      const mediaAccountId = payload.mediaAccountId
        || payload.mediaAccount
        || payload.id
        || payloadData.mediaAccountId
        || payloadData.mediaAccount
        || payloadData.id
        || null;

      return {
        mediaAccountId: mediaAccountId ? String(mediaAccountId) : null,
        type: payload.type || fallbackType || payloadData.type || null,
        data: payloadData
      };
    };

    const resolveMediaAccountId = (payload = {}) => {
      const normalized = normalizeWorkerEnvelope(payload);
      return normalized.mediaAccountId || null;
    };

    const findWorkerProcessByMediaAccount = (mediaAccountId) => {
      if (!mediaAccountId) {
        return { workerProcess: null, providerId: null };
      }

      for (const [id, process] of manager.processes.entries()) {
        if (String(process.mediaAccountID) === String(mediaAccountId)) {
          return {
            workerProcess: process,
            providerId: id
          };
        }
      }

      return { workerProcess: null, providerId: null };
    };

    socket.on('worker:request', async (payload = {}) => {
      try {
        if (!socket.permissions?.includes('process_status')) {
          emitWorkerError(payload.id || socket.userId, 'Insufficient permissions', 'INSUFFICIENT_PERMISSIONS');
          return;
        }

        const requestedId = payload.id;
        if (!requestedId) {
          emitWorkerError(socket.userId, 'Missing required field: id', 'MISSING_ID');
          return;
        }

        // Check if requestedId is one of the user's workspaces
        if (socket.workspaceIds.includes(String(requestedId))) {
          const accounts = manager.getProcessesByWorkspace(requestedId) || [];
          emitWorkerEvent('workspace_updated', requestedId, {
            accounts,
            workspaceId: requestedId
          });
          return;
        }

        // Check if user has access to this media account
        if (!socket.mediaAccountIds.includes(String(requestedId))) {
          emitWorkerError(requestedId, 'Access denied', 'ACCESS_DENIED');
          return;
        }

        // Find which workspace this account belongs to for the manager lookup
        let accountWorkspaceId = null;
        for (const [wsId, accountIds] of socket.workspaceAccountMap.entries()) {
          if (accountIds.includes(String(requestedId))) {
            accountWorkspaceId = wsId;
            break;
          }
        }

        const processStatus = manager.getProcessByMediaAccount(accountWorkspaceId, requestedId);
        if (!processStatus) {
          emitWorkerEvent('status', requestedId, { status: 'process shutdown' });
          return;
        }

        emitWorkerEvent('status', requestedId, {
          status: processStatus.status,
          message: processStatus.message
        });
      } catch (error) {
        socketLogger.error('Error handling worker:request', {
          userId: socket.userId,
          socketId: socket.id,
          error: error.message,
          stack: error.stack
        });
        emitWorkerError(payload.id || socket.userId, 'Failed to process worker request', 'WORKER_REQUEST_ERROR');
      }
    });

    socket.on('worker:requestAll', async (payload = {}) => {
      try {
        if (!socket.permissions?.includes('process_status')) {
          emitWorkerError(socket.userId, 'Insufficient permissions', 'INSUFFICIENT_PERMISSIONS');
          return;
        }

        const ids = Array.isArray(payload.ids) ? payload.ids : [];
        if (ids.length === 0) {
          emitWorkerError(socket.userId, 'Missing required field: ids[]', 'MISSING_IDS');
          return;
        }

        // Filter to only IDs the user has access to
        const allowedIds = ids.filter(id => socket.mediaAccountIds.includes(String(id)));

        // Collect statuses across all user workspaces
        const allStatuses = [];
        for (const wsId of socket.workspaceIds) {
          const statuses = manager.getProcessesByMediaAccounts(wsId, allowedIds);
          if (statuses) allStatuses.push(...statuses);
        }
        const statusById = new Map(
          allStatuses.map((process) => [String(process.mediaAccountId), process])
        );

        allowedIds.forEach((id) => {
          const status = statusById.get(String(id));

          if (!status) {
            emitWorkerEvent('status', id, { status: 'process shutdown' });
            return;
          }

          emitWorkerEvent('status', id, {
            status: status.status,
            message: status.message
          });
        });
      } catch (error) {
        socketLogger.error('Error handling worker:requestAll', {
          userId: socket.userId,
          socketId: socket.id,
          error: error.message,
          stack: error.stack
        });
        emitWorkerError(socket.userId, 'Failed to process worker batch request', 'WORKER_REQUEST_ALL_ERROR');
      }
    });

    // Enhanced workspace data handler with error handling and validation
    socket.on('workspaceData', async () => {
      try {
        if (!socket.permissions?.includes('process_status')) {
          socketLogger.warn('Unauthorized workspaceData request', {
            userId: socket.userId,
            socketId: socket.id,
            permissions: socket.permissions
          });
          emitWorkerError(socket.userId, 'Insufficient permissions for workspace data', 'INSUFFICIENT_PERMISSIONS');
          return;
        }

        // Collect processes across all user workspaces
        for (const wsId of socket.workspaceIds) {
          const accounts = manager.getProcessesByWorkspace(wsId);
          
          if (!accounts || accounts.length === 0) {
            emitWorkerEvent('workspace_updated', wsId, { accounts: [], workspaceId: wsId, message: 'No processes found' });
            continue;
          }

          const accountStatuses = accounts.map((account) => ({
            id: account.mediaAccountId || account.id,
            mediaAccountId: account.mediaAccountId || account.id,
            status: account.status,
            lastUpdate: account.lastUpdate || new Date().toISOString(),
            processCount: account.processCount || 0
          }));

          emitWorkerEvent('workspace_updated', wsId, {
            accounts: accountStatuses,
            workspaceId: wsId
          });

          socketLogger.debug('Workspace data sent', {
            userId: socket.userId,
            workspaceId: wsId,
            accountCount: accountStatuses.length
          });
        }

      } catch (error) {
        socketLogger.error('Error handling workspaceData request:', error);
        emitWorkerError(socket.userId, 'Failed to retrieve workspace data', 'WORKSPACE_DATA_ERROR');
      }
    });

    socket.on('accountData', async (data) => {
      try {
        if (!socket.permissions?.includes('process_status')) {
          socketLogger.warn('Unauthorized workspaceData request', {
            userId: socket.userId,
            socketId: socket.id,
            permissions: socket.permissions
          });
          emitWorkerError(socket.userId, 'Insufficient permissions for workspace data', 'INSUFFICIENT_PERMISSIONS');
          return;
        }

        // Collect processes across all user workspaces
        for (const wsId of socket.workspaceIds) {
          const accounts = manager.getProcessesByWorkspace(wsId);
          
          if (!accounts || accounts.length === 0) {
            emitWorkerEvent('workspace_updated', wsId, { accounts: [], workspaceId: wsId, message: 'No processes found' });
            continue;
          }

          const accountStatuses = accounts.map((account) => ({
            id: account.mediaAccountId || account.id,
            mediaAccountId: account.mediaAccountId || account.id,
            status: account.status,
            lastUpdate: account.lastUpdate || new Date().toISOString(),
            processCount: account.processCount || 0
          }));

          emitWorkerEvent('workspace_updated', wsId, {
            accounts: accountStatuses,
            workspaceId: wsId
          });

          socketLogger.debug('Workspace data sent', {
            userId: socket.userId,
            workspaceId: wsId,
            accountCount: accountStatuses.length
          });
        }

      } catch (error) {
        socketLogger.error('Error handling workspaceData request:', error);
        emitWorkerError(socket.userId, 'Failed to retrieve workspace data', 'WORKSPACE_DATA_ERROR');
      }
    });

    // Enhanced testing handler with rate limiting
    let testingRequestCount = 0;
    const testingRequestLimit = 10;
    const testingWindowMs = 60000; // 1 minute
    
    socket.on('testing', (data) => {
      testingRequestCount++;
      
      if (testingRequestCount > testingRequestLimit) {
        socketLogger.warn('Testing request rate limit exceeded', {
          userId: socket.userId,
          socketId: socket.id,
          requestCount: testingRequestCount
        });
        emitWorkerError(socket.userId, 'Rate limit exceeded for testing requests', 'RATE_LIMIT_EXCEEDED');
        return;
      }
      
      // Reset counter after window
      setTimeout(() => {
        testingRequestCount = Math.max(0, testingRequestCount - 1);
      }, testingWindowMs);

      emitWorkerEvent('testing', socket.userId, {
        message: 'Production test successful',
        socketId: socket.id,
        data: data
      });

      socketLogger.debug('Testing request handled', {
        userId: socket.userId,
        socketId: socket.id,
        data: data
      });
    });

    const handleSearchLinkedinId = async (input = {}) => {
      try {
        const normalized = normalizeWorkerEnvelope(input, 'search_linkedin_id');
        const payload = {
          ...input,
          ...normalized.data,
          mediaAccountId: normalized.mediaAccountId || input.mediaAccountId || input.mediaAccount || input.id
        };

        const { uuid, workspaceId, userId, parameterType, keyword, limit = 20, mediaAccountId } = payload;
        
        // Validate required fields (mediaAccountId now required from client)
        if (!uuid || !workspaceId || !userId || !parameterType || !keyword || !mediaAccountId) {
          emitWorkerEvent('search_linkedin_id_response', mediaAccountId || socket.userId, {
            uuid: uuid || 'unknown',
            status: 'error',
            message: 'Missing required fields (uuid, workspaceId, userId, parameterType, keyword, mediaAccountId)'
          });
          return;
        }

        // Validate user has access to this workspace and media account
        if (!socket.workspaceIds.includes(workspaceId)) {
          socketLogger.warn('LinkedIn search access denied - workspace not in user workspaces', {
            userId: socket.userId,
            requestedWorkspaceId: workspaceId,
            uuid
          });
          emitWorkerEvent('search_linkedin_id_response', mediaAccountId, {
            uuid,
            status: 'error',
            message: 'Access denied to workspace'
          });
          return;
        }

        socketLogger.info('LinkedIn ID search request received', {
          userId: socket.userId,
          socketId: socket.id,
          uuid,
          mediaAccountId: mediaAccountId,
          accountProvider: socket.accountProvider,
          parameterType,
          keyword: keyword ? '***' : 'none'
        });

        // Send searching status to user
        emitWorkerEvent('search_linkedin_id_response', mediaAccountId, {
          uuid,
          status: 'searching'
        });

        // Forward to WorkerManager - result will be emitted via WebSocket when worker completes
        const result = await manager.addTask(uuid, 'linkedin_search_id', workspaceId, {
          userId,
          parameterType,
          keyword,
          limit,
          mediaAccountId
        });

        // Check if task was successfully posted to worker
        if (!result.success) {
          socketLogger.error('Failed to post task to worker', {
            userId: socket.userId,
            uuid,
            error: result.error
          });
          
          emitWorkerEvent('search_linkedin_id_response', mediaAccountId, {
            uuid,
            status: 'error',
            message: result.error || 'Failed to post task to worker'
          });
        } else {
          socketLogger.info('Task posted to worker successfully', {
            userId: socket.userId,
            uuid,
            taskId: result.taskId
          });
          // Result will be emitted by WorkerManager when task completes
        }

      } catch (error) {
        socketLogger.error('Error handling LinkedIn search request:', error);
        emitWorkerEvent('search_linkedin_id_response', input?.mediaAccountId || input?.mediaAccount || socket.userId, {
          uuid: input.uuid || 'unknown',
          status: 'error',
          message: 'Internal server error'
        });
      }
    };

    const handleSnPeopleSearch = async (input = {}) => {
      try {
        const normalized = normalizeWorkerEnvelope(input, 'sn_people_search');
        const payload = {
          ...input,
          ...normalized.data,
          mediaAccountId: normalized.mediaAccountId || input.mediaAccountId || input.mediaAccount || input.id
        };

        const { uuid, workspaceId, userId, searchParams, mediaAccountId } = payload;
        
        // Validate required fields (mediaAccountId now required from client)
        if (!uuid || !workspaceId || !userId || !searchParams || !mediaAccountId) {
          emitWorkerEvent('sn_people_search_response', mediaAccountId || socket.userId, {
            uuid: uuid || 'unknown',
            status: 'error',
            message: 'Missing required fields (uuid, workspaceId, userId, searchParams, mediaAccountId)'
          });
          return;
        }

        // Validate user has access to this workspace
        if (!socket.workspaceIds.includes(workspaceId)) {
          socketLogger.warn('LinkedIn people search access denied - workspace not in user workspaces', {
            userId: socket.userId,
            requestedWorkspaceId: workspaceId,
            uuid
          });
          emitWorkerEvent('sn_people_search_response', mediaAccountId, {
            uuid,
            status: 'error',
            message: 'Access denied to workspace'
          });
          return;
        }

        // Pass searchParams as-is - transformation will happen in performSNLinkedinSearch
        // This allows the same transformation logic to be used by both ioServer and sendLISNInvites
        socketLogger.info('LinkedIn People Search request received', {
          userId: socket.userId,
          socketId: socket.id,
          uuid,
          mediaAccountId: mediaAccountId,
          accountProvider: socket.accountProvider,
          searchName: searchParams.name,
          paramCount: Object.keys(searchParams).length
        });

        // Send searching status to user
        emitWorkerEvent('sn_people_search_response', mediaAccountId, {
          uuid,
          status: 'searching'
        });

        // Forward to WorkerManager - result will be emitted via WebSocket when worker completes
        const result = await manager.addTask(uuid, 'sn_people_search', workspaceId, {
          userId,
          searchParams: searchParams,
          mediaAccountId
        });

        // Check if task was successfully posted to worker
        if (!result.success) {
          socketLogger.error('Failed to post people search task to worker', {
            userId: socket.userId,
            uuid,
            error: result.error
          });
          
          emitWorkerEvent('sn_people_search_response', mediaAccountId, {
            uuid,
            status: 'error',
            message: result.error || 'Failed to post task to worker'
          });
        } else {
          socketLogger.info('People search task posted to worker successfully', {
            userId: socket.userId,
            uuid,
            taskId: result.taskId
          });
          // Result will be emitted by WorkerManager when task completes
        }

      } catch (error) {
        socketLogger.error('Error handling LinkedIn people search request:', error);
        emitWorkerEvent('sn_people_search_response', input?.mediaAccountId || input?.mediaAccount || socket.userId, {
          uuid: input.uuid || 'unknown',
          status: 'error',
          message: 'Internal server error'
        });
      }
    };

    const handleInviteTest = async (input = {}) => {
      try {
        const normalized = normalizeWorkerEnvelope(input, 'invite_test');
        const payload = {
          ...input,
          ...normalized.data,
          mediaAccountId: normalized.mediaAccountId || input.mediaAccountId || input.mediaAccount || input.id
        };

        const { uuid, workspaceId, userId, mediaAccountId } = payload;
        
        // Validate required fields (mediaAccountId now required from client)
        if (!uuid || !workspaceId || !userId || !mediaAccountId) {
          emitWorkerEvent('invite_test_response', mediaAccountId || socket.userId, {
            uuid: uuid || 'unknown',
            status: 'error',
            message: 'Missing required fields (uuid, workspaceId, userId, mediaAccountId)'
          });
          return;
        }

        // Validate user has access to this workspace
        if (!socket.workspaceIds.includes(workspaceId)) {
          socketLogger.warn('Test invite access denied - workspace not in user workspaces', {
            userId: socket.userId,
            requestedWorkspaceId: workspaceId,
            uuid
          });
          emitWorkerEvent('invite_test_response', mediaAccountId, {
            uuid,
            status: 'error',
            message: 'Access denied to workspace'
          });
          return;
        }

        socketLogger.info('Test invite request received', {
          userId: socket.userId,
          socketId: socket.id,
          uuid,
          mediaAccountId: mediaAccountId,
          accountProvider: socket.accountProvider
        });

        // Send processing status to user
        emitWorkerEvent('invite_test_response', mediaAccountId, {
          uuid,
          status: 'processing'
        });

        // Forward to WorkerManager - inviteTest retrieves all data from database
        const result = await manager.addTask(uuid, 'invite_test', workspaceId, {
          userId,
          mediaAccountId
        });

        // Check if task was successfully posted to worker
        if (!result.success) {
          socketLogger.error('Failed to post invite test task to worker', {
            userId: socket.userId,
            uuid,
            error: result.error
          });
          
          emitWorkerEvent('invite_test_response', mediaAccountId, {
            uuid,
            status: 'error',
            message: result.error || 'Failed to post task to worker'
          });
        } else {
          socketLogger.info('Test invite task posted to worker successfully', {
            userId: socket.userId,
            uuid,
            taskId: result.taskId
          });
          // Result will be emitted by WorkerManager when task completes
        }

      } catch (error) {
        socketLogger.error('Error handling test invite request:', error);
        emitWorkerEvent('invite_test_response', input?.mediaAccountId || input?.mediaAccount || socket.userId, {
          uuid: input.uuid || 'unknown',
          status: 'error',
          message: 'Internal server error'
        });
      }
    };

    const handleConnectionRequest = async (input = {}) => {
      try {
        const normalized = normalizeWorkerEnvelope(input, 'connection_request');
        const payload = {
          ...input,
          ...normalized.data,
          mediaAccountId: normalized.mediaAccountId || input.mediaAccountId || input.mediaAccount || input.id
        };

        const { uuid, workspaceId, userId, mediaAccountId } = payload;

        if (!uuid || !workspaceId || !userId || !mediaAccountId) {
          emitWorkerEvent('connection_request_response', mediaAccountId || socket.userId, {
            uuid: uuid || 'unknown',
            status: 'error',
            message: 'Missing required fields (uuid, workspaceId, userId, mediaAccountId)'
          });
          return;
        }

        if (!socket.workspaceIds.includes(workspaceId)) {
          socketLogger.warn('Connection request access denied - workspace not in user workspaces', {
            userId: socket.userId,
            requestedWorkspaceId: workspaceId,
            uuid
          });
          emitWorkerEvent('connection_request_response', mediaAccountId, {
            uuid,
            status: 'error',
            message: 'Access denied to workspace'
          });
          return;
        }

        socketLogger.info('Connection request received', {
          userId: socket.userId,
          socketId: socket.id,
          uuid,
          mediaAccountId,
          accountProvider: socket.accountProvider
        });

        emitWorkerEvent('connection_request_response', mediaAccountId, {
          uuid,
          status: 'processing'
        });

        const result = await manager.addTask(uuid, 'connection_request', workspaceId, {
          userId,
          mediaAccountId
        });

        if (!result.success) {
          socketLogger.error('Failed to post connection request task to worker', {
            userId: socket.userId,
            uuid,
            error: result.error
          });

          emitWorkerEvent('connection_request_response', mediaAccountId, {
            uuid,
            status: 'error',
            message: result.error || 'Failed to post task to worker'
          });
        } else {
          socketLogger.info('Connection request task posted to worker successfully', {
            userId: socket.userId,
            uuid,
            taskId: result.taskId
          });
        }
      } catch (error) {
        socketLogger.error('Error handling connection request:', error);
        emitWorkerEvent('connection_request_response', input?.mediaAccountId || input?.mediaAccount || socket.userId, {
          uuid: input.uuid || 'unknown',
          status: 'error',
          message: 'Internal server error'
        });
      }
    };

    const handlePreviewConnectionRequest = async (input = {}) => {
      try {
        const normalized = normalizeWorkerEnvelope(input, 'preview_connection_request');
        const payload = {
          ...input,
          ...normalized.data,
          mediaAccountId: normalized.mediaAccountId || input.mediaAccountId || input.mediaAccount || input.id
        };

        const { uuid, workspaceId, userId, mediaAccountId, searchType, peopleSearchId } = payload;

        if (!uuid || !workspaceId || !userId || !mediaAccountId || !searchType || !peopleSearchId) {
          emitWorkerEvent('preview_connection_request_response', mediaAccountId || socket.userId, {
            uuid: uuid || 'unknown',
            status: 'error',
            message: 'Missing required fields (uuid, workspaceId, userId, mediaAccountId, searchType, peopleSearchId)'
          });
          return;
        }

        if (!socket.workspaceIds.includes(workspaceId)) {
          emitWorkerEvent('preview_connection_request_response', mediaAccountId, {
            uuid,
            status: 'error',
            message: 'Access denied to workspace'
          });
          return;
        }

        emitWorkerEvent('preview_connection_request_response', mediaAccountId, {
          uuid,
          status: 'processing'
        });

        const result = await manager.addTask(uuid, 'preview_connection_request', workspaceId, {
          userId,
          mediaAccountId,
          searchType,
          peopleSearchId
        });

        if (!result.success) {
          emitWorkerEvent('preview_connection_request_response', mediaAccountId, {
            uuid,
            status: 'error',
            message: result.error || 'Failed to post task to worker'
          });
        }
      } catch (error) {
        socketLogger.error('Error handling preview connection request:', error);
        emitWorkerEvent('preview_connection_request_response', input?.mediaAccountId || input?.mediaAccount || socket.userId, {
          uuid: input.uuid || 'unknown',
          status: 'error',
          message: 'Internal server error'
        });
      }
    };

    // ── Voice Summary Generation Handler ────────────────────────────────────
    // Runs directly in the socket process (no worker queue) since it only
    // calls the Anthropic LLM and doesn't touch Unipile / LinkedIn APIs.
    const handleGenerateVoiceSummary = async (input = {}) => {
      socketLogger.info('handleGenerateVoiceSummary ENTERED', {
        userId: socket.userId,
        inputKeys: Object.keys(input || {}),
        hasTextSample1: !!input?.textSample1,
        hasUuid: !!input?.uuid,
        mediaAccountId: input?.mediaAccountId
      });
      try {
        const normalized = normalizeWorkerEnvelope(input, 'generate_voice_summary');
        const payload = {
          ...input,
          ...normalized.data,
          mediaAccountId: normalized.mediaAccountId || input.mediaAccountId || input.mediaAccount || input.id
        };

        const {
          uuid, workspaceId, mediaAccountId,
          textSample1, textSample2, textSample3,
          role, targetAudience, goals, achievements,
          articleSample, conversationSample
        } = payload;

        if (!uuid || !workspaceId || !mediaAccountId) {
          emitWorkerEvent('voice_summary_response', mediaAccountId || socket.userId, {
            uuid: uuid || 'unknown',
            status: 'error',
            message: 'Missing required fields (uuid, workspaceId, mediaAccountId)'
          });
          return;
        }

        if (!textSample1 || !textSample2 || !textSample3) {
          emitWorkerEvent('voice_summary_response', mediaAccountId, {
            uuid,
            status: 'error',
            message: 'All three text samples are required'
          });
          return;
        }

        if (!socket.workspaceIds.includes(workspaceId)) {
          socketLogger.warn('Voice summary access denied - workspace not in user workspaces', {
            userId: socket.userId,
            requestedWorkspaceId: workspaceId,
            uuid
          });
          emitWorkerEvent('voice_summary_response', mediaAccountId, {
            uuid,
            status: 'error',
            message: 'Access denied to workspace'
          });
          return;
        }

        socketLogger.info('Voice summary generation request received (direct LLM)', {
          userId: socket.userId,
          socketId: socket.id,
          uuid,
          mediaAccountId
        });

        // Emit processing status immediately
        emitWorkerEvent('voice_summary_response', mediaAccountId, {
          uuid,
          status: 'processing'
        });

        // Call profileAnalyzer directly — no worker queue needed
        const professionalInfo = { role, targetAudience, goals, achievements };
        const writingSamples = {
          linkedinPost1: textSample1,
          linkedinPost2: textSample2,
          linkedinPost3: textSample3,
          articleSample: articleSample || '',
          conversationSamples: conversationSample || ''
        };

        const result = await analyzeProfile(
          getAnthropicClient(),
          professionalInfo,
          writingSamples,
          socketLogger
        );

        if (result.success) {
          socketLogger.info('Brand profile generated successfully (direct LLM)', { uuid, mediaAccountId });
          emitWorkerEvent('voice_summary_response', mediaAccountId, {
            uuid,
            status: 'success',
            summary: result.styleSummary,
            backgroundSummary: result.backgroundSummary
          });
        } else {
          socketLogger.error('Brand profile generation failed', { uuid, error: result.error });
          emitWorkerEvent('voice_summary_response', mediaAccountId, {
            uuid,
            status: 'error',
            message: result.error || 'Failed to generate brand profile'
          });
        }
      } catch (error) {
        socketLogger.error('Error handling voice summary request', {
          errorMessage: error?.message,
          errorStack: error?.stack,
          errorName: error?.name,
          inputKeys: Object.keys(input || {}),
          mediaAccountId: input?.mediaAccountId
        });
        emitWorkerEvent('voice_summary_response', input?.mediaAccountId || input?.mediaAccount || socket.userId, {
          uuid: input?.uuid || 'unknown',
          status: 'error',
          message: error?.message || 'Internal server error'
        });
      }
    };

    // Legacy listeners kept for backward compatibility
    socket.on('search_linkedin_id', handleSearchLinkedinId);
    socket.on('sn_people_search', handleSnPeopleSearch);
    socket.on('test_invite', handleInviteTest);
    socket.on('connection_request', handleConnectionRequest);

    // ── Classic Post Search Handler ────────────────────────────────────────
    const handleCPostSearch = async (input = {}) => {
      try {
        const normalized = normalizeWorkerEnvelope(input, 'c_post_search');
        const payload = {
          ...input,
          ...normalized.data,
          mediaAccountId: normalized.mediaAccountId || input.mediaAccountId || input.mediaAccount || input.id
        };

        const { uuid, workspaceId, userId, searchParams, mediaAccountId } = payload;

        if (!uuid || !workspaceId || !userId || !searchParams || !mediaAccountId) {
          emitWorkerEvent('c_post_search_response', mediaAccountId || socket.userId, {
            uuid: uuid || 'unknown',
            status: 'error',
            message: 'Missing required fields (uuid, workspaceId, userId, searchParams, mediaAccountId)'
          });
          return;
        }

        if (!socket.workspaceIds.includes(workspaceId)) {
          emitWorkerEvent('c_post_search_response', mediaAccountId, {
            uuid,
            status: 'error',
            message: 'Access denied to workspace'
          });
          return;
        }

        socketLogger.info('Classic Post Search request received', {
          userId: socket.userId,
          uuid,
          mediaAccountId,
          searchName: searchParams.name,
          paramCount: Object.keys(searchParams).length
        });

        emitWorkerEvent('c_post_search_response', mediaAccountId, {
          uuid,
          status: 'searching'
        });

        const result = await manager.addTask(uuid, 'c_post_search', workspaceId, {
          userId,
          searchParams,
          mediaAccountId
        });

        if (!result.success) {
          emitWorkerEvent('c_post_search_response', mediaAccountId, {
            uuid,
            status: 'error',
            message: result.error || 'Failed to post task to worker'
          });
        }
      } catch (error) {
        socketLogger.error('Error handling classic post search request:', error);
        emitWorkerEvent('c_post_search_response', input?.mediaAccountId || input?.mediaAccount || socket.userId, {
          uuid: input.uuid || 'unknown',
          status: 'error',
          message: 'Internal server error'
        });
      }
    };

    // ── Classic People Search Handler ──────────────────────────────────────
    const handleCPeopleSearch = async (input = {}) => {
      try {
        const normalized = normalizeWorkerEnvelope(input, 'c_people_search');
        const payload = {
          ...input,
          ...normalized.data,
          mediaAccountId: normalized.mediaAccountId || input.mediaAccountId || input.mediaAccount || input.id
        };

        const { uuid, workspaceId, userId, searchParams, mediaAccountId } = payload;

        if (!uuid || !workspaceId || !userId || !searchParams || !mediaAccountId) {
          emitWorkerEvent('c_people_search_response', mediaAccountId || socket.userId, {
            uuid: uuid || 'unknown',
            status: 'error',
            message: 'Missing required fields (uuid, workspaceId, userId, searchParams, mediaAccountId)'
          });
          return;
        }

        if (!socket.workspaceIds.includes(workspaceId)) {
          emitWorkerEvent('c_people_search_response', mediaAccountId, {
            uuid,
            status: 'error',
            message: 'Access denied to workspace'
          });
          return;
        }

        socketLogger.info('Classic People Search request received', {
          userId: socket.userId,
          uuid,
          mediaAccountId,
          searchName: searchParams.name,
          paramCount: Object.keys(searchParams).length
        });

        emitWorkerEvent('c_people_search_response', mediaAccountId, {
          uuid,
          status: 'searching'
        });

        const result = await manager.addTask(uuid, 'c_people_search', workspaceId, {
          userId,
          searchParams,
          mediaAccountId
        });

        if (!result.success) {
          emitWorkerEvent('c_people_search_response', mediaAccountId, {
            uuid,
            status: 'error',
            message: result.error || 'Failed to post task to worker'
          });
        }
      } catch (error) {
        socketLogger.error('Error handling classic people search request:', error);
        emitWorkerEvent('c_people_search_response', input?.mediaAccountId || input?.mediaAccount || socket.userId, {
          uuid: input.uuid || 'unknown',
          status: 'error',
          message: 'Internal server error'
        });
      }
    };

    // ── Classic Company Search Handler ─────────────────────────────────────
    const handleCCompanySearch = async (input = {}) => {
      try {
        const normalized = normalizeWorkerEnvelope(input, 'c_company_search');
        const payload = {
          ...input,
          ...normalized.data,
          mediaAccountId: normalized.mediaAccountId || input.mediaAccountId || input.mediaAccount || input.id
        };

        const { uuid, workspaceId, userId, searchParams, mediaAccountId } = payload;

        if (!uuid || !workspaceId || !userId || !searchParams || !mediaAccountId) {
          emitWorkerEvent('c_company_search_response', mediaAccountId || socket.userId, {
            uuid: uuid || 'unknown',
            status: 'error',
            message: 'Missing required fields (uuid, workspaceId, userId, searchParams, mediaAccountId)'
          });
          return;
        }

        if (!socket.workspaceIds.includes(workspaceId)) {
          emitWorkerEvent('c_company_search_response', mediaAccountId, {
            uuid,
            status: 'error',
            message: 'Access denied to workspace'
          });
          return;
        }

        socketLogger.info('Classic Company Search request received', {
          userId: socket.userId,
          uuid,
          mediaAccountId,
          searchName: searchParams.name,
          paramCount: Object.keys(searchParams).length
        });

        emitWorkerEvent('c_company_search_response', mediaAccountId, {
          uuid,
          status: 'searching'
        });

        const result = await manager.addTask(uuid, 'c_company_search', workspaceId, {
          userId,
          searchParams,
          mediaAccountId
        });

        if (!result.success) {
          emitWorkerEvent('c_company_search_response', mediaAccountId, {
            uuid,
            status: 'error',
            message: result.error || 'Failed to post task to worker'
          });
        }
      } catch (error) {
        socketLogger.error('Error handling classic company search request:', error);
        emitWorkerEvent('c_company_search_response', input?.mediaAccountId || input?.mediaAccount || socket.userId, {
          uuid: input.uuid || 'unknown',
          status: 'error',
          message: 'Internal server error'
        });
      }
    };

    // ── Post Engagement Task Update Handler ────────────────────────────────
    const handlePostEngagementTaskUpdate = async (input = {}) => {
      try {
        const normalized = normalizeWorkerEnvelope(input, 'post_engagement_task_update');
        const payload = {
          ...input,
          ...normalized.data,
          mediaAccountId: normalized.mediaAccountId || input.mediaAccountId || input.mediaAccount || input.id
        };

        const { uuid, workspaceId, userId, postEngagementSearchId, isUpdate, mediaAccountId } = payload;

        if (!uuid || !workspaceId || !mediaAccountId) {
          emitWorkerEvent('post_engagement_task_update_response', mediaAccountId || socket.userId, {
            uuid: uuid || 'unknown',
            status: 'error',
            message: 'Missing required fields'
          });
          return;
        }

        if (!socket.workspaceIds.includes(workspaceId)) {
          emitWorkerEvent('post_engagement_task_update_response', mediaAccountId, {
            uuid,
            status: 'error',
            message: 'Access denied to workspace'
          });
          return;
        }

        socketLogger.info('Post engagement task update received', {
          userId: socket.userId,
          uuid,
          mediaAccountId,
          postEngagementSearchId,
          isUpdate
        });

        const result = await manager.addTask(uuid, 'post_engagement_task_update', workspaceId, {
          userId,
          postEngagementSearchId,
          isUpdate: !!isUpdate,
          mediaAccountId
        });

        if (!result.success) {
          emitWorkerEvent('post_engagement_task_update_response', mediaAccountId, {
            uuid,
            status: 'error',
            message: result.error || 'Failed to post task to worker'
          });
        } else {
          emitWorkerEvent('post_engagement_task_update_response', mediaAccountId, {
            uuid,
            status: 'success',
            message: isUpdate ? 'Post engagement task updated' : 'Post engagement task created'
          });
        }
      } catch (error) {
        socketLogger.error('Error handling post engagement task update:', error);
        emitWorkerEvent('post_engagement_task_update_response', input?.mediaAccountId || socket.userId, {
          uuid: input.uuid || 'unknown',
          status: 'error',
          message: 'Internal server error'
        });
      }
    };

    // ── Test Rank Posts Handler ──────────────────────────────────────────────
    // Runs directly in the socket process (LLM only, no Unipile).
    const handleTestRankPosts = async (input = {}) => {
      try {
        const normalized = normalizeWorkerEnvelope(input, 'test_rank_posts');
        const payload = {
          ...input,
          ...normalized.data,
          mediaAccountId: normalized.mediaAccountId || input.mediaAccountId || input.mediaAccount || input.id
        };

        const { uuid, workspaceId, mediaAccountId, posts, backgroundSummary, intent } = payload;

        if (!uuid || !workspaceId || !mediaAccountId) {
          emitWorkerEvent('test_rank_posts_response', mediaAccountId || socket.userId, {
            uuid: uuid || 'unknown', status: 'error',
            message: 'Missing required fields (uuid, workspaceId, mediaAccountId)'
          });
          return;
        }

        if (!Array.isArray(posts) || posts.length === 0) {
          emitWorkerEvent('test_rank_posts_response', mediaAccountId, {
            uuid, status: 'error', message: 'No posts provided to rank'
          });
          return;
        }

        if (!backgroundSummary || !intent) {
          emitWorkerEvent('test_rank_posts_response', mediaAccountId, {
            uuid, status: 'error', message: 'backgroundSummary and intent are required'
          });
          return;
        }

        if (!socket.workspaceIds.includes(workspaceId)) {
          emitWorkerEvent('test_rank_posts_response', mediaAccountId, {
            uuid, status: 'error', message: 'Access denied to workspace'
          });
          return;
        }

        emitWorkerEvent('test_rank_posts_response', mediaAccountId, { uuid, status: 'processing' });

        const result = await rankPostsByRelevance(
          getAnthropicClient(), posts, backgroundSummary, intent, socketLogger
        );

        if (result.success) {
          emitWorkerEvent('test_rank_posts_response', mediaAccountId, {
            uuid, status: 'success', ranked: result.ranked
          });
        } else {
          emitWorkerEvent('test_rank_posts_response', mediaAccountId, {
            uuid, status: 'error', message: result.error || 'Ranking failed'
          });
        }
      } catch (error) {
        socketLogger.error('Error handling test rank posts:', error);
        emitWorkerEvent('test_rank_posts_response', input?.mediaAccountId || socket.userId, {
          uuid: input?.uuid || 'unknown', status: 'error', message: 'Internal server error'
        });
      }
    };

    // ── Test Generate Comment Handler ───────────────────────────────────────
    // Runs directly in the socket process (LLM only, no Unipile).
    const handleTestGenerateComment = async (input = {}) => {
      try {
        const normalized = normalizeWorkerEnvelope(input, 'test_generate_comment');
        const payload = {
          ...input,
          ...normalized.data,
          mediaAccountId: normalized.mediaAccountId || input.mediaAccountId || input.mediaAccount || input.id
        };

        const { uuid, workspaceId, mediaAccountId, post, styleSummary, backgroundSummary, intent, allowStories } = payload;

        if (!uuid || !workspaceId || !mediaAccountId) {
          emitWorkerEvent('test_generate_comment_response', mediaAccountId || socket.userId, {
            uuid: uuid || 'unknown', status: 'error',
            message: 'Missing required fields (uuid, workspaceId, mediaAccountId)'
          });
          return;
        }

        if (!post || !styleSummary || !backgroundSummary || !intent) {
          emitWorkerEvent('test_generate_comment_response', mediaAccountId, {
            uuid, status: 'error',
            message: 'post, styleSummary, backgroundSummary, and intent are all required'
          });
          return;
        }

        if (!socket.workspaceIds.includes(workspaceId)) {
          emitWorkerEvent('test_generate_comment_response', mediaAccountId, {
            uuid, status: 'error', message: 'Access denied to workspace'
          });
          return;
        }

        emitWorkerEvent('test_generate_comment_response', mediaAccountId, { uuid, status: 'processing' });

        const postAuthor = post.author || { name: 'Unknown', headline: '' };
        const postContent = post.text || '';

        const result = await generateTestComment(
          getAnthropicClient(), postContent, postAuthor, backgroundSummary, intent, socketLogger, { allowStories: !!allowStories }
        );

        if (result.success) {
          emitWorkerEvent('test_generate_comment_response', mediaAccountId, {
            uuid, status: 'success', comment: result.comment
          });
        } else {
          emitWorkerEvent('test_generate_comment_response', mediaAccountId, {
            uuid, status: 'error', message: result.error || 'Comment generation failed'
          });
        }
      } catch (error) {
        socketLogger.error('Error handling test generate comment:', error);
        emitWorkerEvent('test_generate_comment_response', input?.mediaAccountId || socket.userId, {
          uuid: input?.uuid || 'unknown', status: 'error', message: 'Internal server error'
        });
      }
    };

    // ── AI Post Search Suggest Handler ──────────────────────────────────────
    // Phase 1: Generate search parameter suggestions from intent description.
    // Phase 2 (optional): Select best entities from search results.
    const handleAiPostSearchSuggest = async (input = {}) => {
      try {
        const normalized = normalizeWorkerEnvelope(input, 'ai_post_search_suggest');
        const payload = {
          ...input,
          ...normalized.data,
          mediaAccountId: normalized.mediaAccountId || input.mediaAccountId || input.mediaAccount || input.id
        };

        const { uuid, workspaceId, mediaAccountId, intentDescription, phase, phase1Suggestions, entityResults } = payload;

        if (!uuid || !workspaceId || !mediaAccountId) {
          emitWorkerEvent('ai_post_search_suggest_response', mediaAccountId || socket.userId, {
            uuid: uuid || 'unknown', status: 'error',
            message: 'Missing required fields (uuid, workspaceId, mediaAccountId)'
          });
          return;
        }

        if (!socket.workspaceIds.includes(workspaceId)) {
          emitWorkerEvent('ai_post_search_suggest_response', mediaAccountId, {
            uuid, status: 'error', message: 'Access denied to workspace'
          });
          return;
        }

        emitWorkerEvent('ai_post_search_suggest_response', mediaAccountId, { uuid, status: 'processing' });

        if (phase === 2) {
          // Phase 2: entity selection
          if (!intentDescription || !phase1Suggestions || !entityResults) {
            emitWorkerEvent('ai_post_search_suggest_response', mediaAccountId, {
              uuid, status: 'error', message: 'Phase 2 requires intentDescription, phase1Suggestions, and entityResults'
            });
            return;
          }

          const result = await selectEntities(
            getAnthropicClient(), intentDescription, phase1Suggestions, entityResults, socketLogger
          );

          if (result.success) {
            emitWorkerEvent('ai_post_search_suggest_response', mediaAccountId, {
              uuid, status: 'success', phase: 2,
              finalParams: result.finalParams,
              analysis: result.analysis
            });
          } else {
            emitWorkerEvent('ai_post_search_suggest_response', mediaAccountId, {
              uuid, status: 'error', message: result.error || 'Entity selection failed'
            });
          }
        } else {
          // Phase 1: generate suggestions
          if (!intentDescription) {
            emitWorkerEvent('ai_post_search_suggest_response', mediaAccountId, {
              uuid, status: 'error', message: 'intentDescription is required'
            });
            return;
          }

          const result = await suggestPostSearchParams(
            getAnthropicClient(), intentDescription, socketLogger
          );

          if (result.success) {
            emitWorkerEvent('ai_post_search_suggest_response', mediaAccountId, {
              uuid, status: 'success', phase: 1,
              suggestions: result.suggestions,
              entitySearches: result.entitySearches,
              analysis: result.analysis
            });
          } else {
            emitWorkerEvent('ai_post_search_suggest_response', mediaAccountId, {
              uuid, status: 'error', message: result.error || 'Suggestion generation failed'
            });
          }
        }
      } catch (error) {
        socketLogger.error('Error handling AI post search suggest:', error);
        emitWorkerEvent('ai_post_search_suggest_response', input?.mediaAccountId || socket.userId, {
          uuid: input?.uuid || 'unknown', status: 'error', message: 'Internal server error'
        });
      }
    };

    // ── Series Post Search: multi-page fetch → rate → filter → generate comments ──
    const handleSeriesPostSearch = async (input = {}) => {
      try {
        const normalized = normalizeWorkerEnvelope(input, 'series_post_search');
        const payload = {
          ...input,
          ...normalized.data,
          mediaAccountId: normalized.mediaAccountId || input.mediaAccountId || input.mediaAccount || input.id
        };

        const { uuid, workspaceId, mediaAccountId, searchParams, backgroundSummary, styleSummary, intent, allowStories } = payload;

        if (!uuid || !workspaceId || !mediaAccountId || !searchParams) {
          emitWorkerEvent('series_post_search_response', mediaAccountId || socket.userId, {
            uuid: uuid || 'unknown', status: 'error',
            message: 'Missing required fields (uuid, workspaceId, mediaAccountId, searchParams)'
          });
          return;
        }

        if (!backgroundSummary || !styleSummary || !intent) {
          emitWorkerEvent('series_post_search_response', mediaAccountId, {
            uuid, status: 'error',
            message: 'backgroundSummary, styleSummary, and intent are all required'
          });
          return;
        }

        if (!socket.workspaceIds.includes(workspaceId)) {
          emitWorkerEvent('series_post_search_response', mediaAccountId, {
            uuid, status: 'error', message: 'Access denied to workspace'
          });
          return;
        }

        // Look up the Unipile provider ID from the MediaAccount table
        const accountResult = await rawQuery(
          { text: 'SELECT "providerId" FROM "MediaAccount" WHERE id = $1 LIMIT 1', values: [mediaAccountId] },
          socketLogger
        );

        if (!accountResult?.success || !accountResult.data?.length || !accountResult.data[0].providerId) {
          emitWorkerEvent('series_post_search_response', mediaAccountId, {
            uuid, status: 'error', message: 'Media account not found or missing provider ID'
          });
          return;
        }

        const providerId = accountResult.data[0].providerId;

        emitWorkerEvent('series_post_search_response', mediaAccountId, {
          uuid, status: 'processing', phase: 'searching', message: 'Fetching posts (page 1)…'
        });

        // ── Phase 1: Fetch up to 3 pages of posts ─────────────────────────
        const allPosts = [];
        let cursor = null;
        const maxPages = 3;

        for (let page = 1; page <= maxPages; page++) {
          const searchResult = await performClassicPostSearch(
            providerId, socketLogger, searchParams, cursor
          );

          if (searchResult.error) {
            socketLogger.warn(`Series search page ${page} failed`, { error: searchResult.error });
            break;
          }

          const items = searchResult.response?.items || [];
          allPosts.push(...items);
          cursor = searchResult.response?.cursor || null;

          socketLogger.info(`Series search page ${page} complete`, {
            itemsThisPage: items.length,
            totalSoFar: allPosts.length,
            hasCursor: !!cursor
          });

          emitWorkerEvent('series_post_search_response', mediaAccountId, {
            uuid, status: 'processing', phase: 'searching',
            message: `Fetched page ${page} (${allPosts.length} posts total)…`
          });

          if (!cursor) break; // No more pages
          if (page < maxPages) {
            // Wait 1-3 seconds between searches
            const delay = 1000 + Math.random() * 2000;
            await new Promise(resolve => setTimeout(resolve, delay));
          }
        }

        if (allPosts.length === 0) {
          emitWorkerEvent('series_post_search_response', mediaAccountId, {
            uuid, status: 'error', message: 'No posts found across all pages'
          });
          return;
        }

        // ── Phase 2: AI rates all posts ────────────────────────────────────
        emitWorkerEvent('series_post_search_response', mediaAccountId, {
          uuid, status: 'processing', phase: 'rating',
          message: `Rating ${allPosts.length} posts…`
        });

        const rateResult = await ratePostsForSeries(
          getAnthropicClient(), allPosts, backgroundSummary, intent, socketLogger
        );

        if (!rateResult.success) {
          emitWorkerEvent('series_post_search_response', mediaAccountId, {
            uuid, status: 'error', message: rateResult.error || 'Post rating failed'
          });
          return;
        }

        // ── Phase 3: Filter and de-duplicate ───────────────────────────────
        const qualifying = filterAndDeduplicate(rateResult.ratings, 7);

        socketLogger.info('Series rating complete', {
          totalRated: rateResult.ratings.length,
          qualifying: qualifying.length,
          allRatings: rateResult.ratings.map(r => ({ id: r.id, rating: r.rating }))
        });

        if (qualifying.length === 0) {
          emitWorkerEvent('series_post_search_response', mediaAccountId, {
            uuid, status: 'success', phase: 'complete',
            posts: allPosts,
            ratings: rateResult.ratings,
            qualifying: [],
            comments: [],
            message: 'No posts scored above 7 after filtering'
          });
          return;
        }

        // Build a lookup map for quick post retrieval
        const postMap = new Map();
        for (const p of allPosts) {
          if (p.id) postMap.set(p.id, p);
        }

        // ── Phase 4: Generate comments for each qualifying post ────────────
        emitWorkerEvent('series_post_search_response', mediaAccountId, {
          uuid, status: 'processing', phase: 'commenting',
          message: `Generating comments for ${qualifying.length} posts…`
        });

        const comments = [];
        for (let i = 0; i < qualifying.length; i++) {
          const q = qualifying[i];
          const post = postMap.get(q.id);
          if (!post) {
            socketLogger.warn('Qualifying post not found in post map', { id: q.id });
            continue;
          }

          emitWorkerEvent('series_post_search_response', mediaAccountId, {
            uuid, status: 'processing', phase: 'commenting',
            message: `Generating comment ${i + 1} of ${qualifying.length}…`
          });

          const commentResult = await generateTestComment(
            getAnthropicClient(),
            post.text || '',
            post.author || {},
            backgroundSummary,
            intent,
            socketLogger,
            { allowStories: !!allowStories }
          );

          comments.push({
            postId: q.id,
            rating: q.rating,
            authorId: q.authorId,
            comment: commentResult.success ? commentResult.comment : null,
            error: commentResult.success ? null : commentResult.error
          });
        }

        // ── Done — send everything back ────────────────────────────────────
        emitWorkerEvent('series_post_search_response', mediaAccountId, {
          uuid,
          status: 'success',
          phase: 'complete',
          posts: allPosts,
          ratings: rateResult.ratings,
          qualifying,
          comments,
          message: `Generated ${comments.filter(c => c.comment).length} comments for ${qualifying.length} qualifying posts`
        });

      } catch (error) {
        socketLogger.error('Error in series post search:', error);
        emitWorkerEvent('series_post_search_response', input?.mediaAccountId || socket.userId, {
          uuid: input?.uuid || 'unknown', status: 'error', message: 'Internal server error'
        });
      }
    };

    socket.on('action:submit', async (payload = {}) => {
      socketLogger.info('action:submit received', {
        userId: socket.userId,
        socketId: socket.id,
        payloadType: payload?.type,
        hasData: !!payload?.data,
        mediaAccountId: payload?.mediaAccountId,
        dataKeys: payload?.data ? Object.keys(payload.data) : []
      });

      const normalized = normalizeWorkerEnvelope(payload);
      const actionType = normalized.type;
      const actionPayload = {
        ...payload,
        ...normalized.data,
        mediaAccountId: normalized.mediaAccountId || payload.mediaAccountId || payload.mediaAccount || payload.id
      };

      if (!actionType) {
        emitWorkerError(actionPayload.mediaAccountId || socket.userId, 'Missing required field: type', 'MISSING_ACTION_TYPE');
        return;
      }

      switch (actionType) {
        case 'search_linkedin_id':
          await handleSearchLinkedinId(actionPayload);
          break;
        case 'sn_people_search':
          await handleSnPeopleSearch(actionPayload);
          break;
        case 'invite_test':
          await handleInviteTest(actionPayload);
          break;
        case 'connection_request':
          await handleConnectionRequest(actionPayload);
          break;
        case 'preview_connection_request':
          await handlePreviewConnectionRequest(actionPayload);
          break;
        case 'generate_voice_summary':
          await handleGenerateVoiceSummary(actionPayload);
          break;
        case 'c_post_search':
          await handleCPostSearch(actionPayload);
          break;
        case 'c_people_search':
          await handleCPeopleSearch(actionPayload);
          break;
        case 'c_company_search':
          await handleCCompanySearch(actionPayload);
          break;
        case 'post_engagement_task_update':
          await handlePostEngagementTaskUpdate(actionPayload);
          break;
        case 'test_rank_posts':
          await handleTestRankPosts(actionPayload);
          break;
        case 'test_generate_comment':
          await handleTestGenerateComment(actionPayload);
          break;
        case 'ai_post_search_suggest':
          await handleAiPostSearchSuggest(actionPayload);
          break;
        case 'series_post_search':
          await handleSeriesPostSearch(actionPayload);
          break;
        default:
          emitWorkerError(
            actionPayload.mediaAccountId || socket.userId,
            `Unsupported action type: ${actionType}`,
            'UNSUPPORTED_ACTION_TYPE'
          );
      }
    });

    // Worker Control Handlers
    
    // Start/Create a worker for a specific media account
    socket.on('start_worker', async (data = {}) => {
      try {
        const mediaAccountId = resolveMediaAccountId(data);
        
        if (!socket.permissions?.includes('worker_control')) {
          socketLogger.warn('Unauthorized start_worker attempt', {
            userId: socket.userId,
            socketId: socket.id
          });
          emitWorkerError(socket.userId, 'Insufficient permissions for worker control', 'INSUFFICIENT_PERMISSIONS');
          return;
        }

        if (!mediaAccountId) {
          emitWorkerError(socket.userId, 'mediaAccountId is required', 'MISSING_ACCOUNT_ID');
          return;
        }

        // Check if user has access to this media account
        if (!socket.mediaAccountIds.includes(String(mediaAccountId))) {
          emitWorkerError(mediaAccountId, 'Account does not belong to your workspaces', 'WORKSPACE_MISMATCH');
          return;
        }

        // Get the media account from database
        const { readRecord } = require('../utilities/database/postgres/queries/CorePgCRUD');
        const accountResult = await readRecord('MediaAccount', { id: mediaAccountId }, socketLogger);
        
        if (!accountResult || !accountResult.data || accountResult.data.length === 0) {
          emitWorkerError(mediaAccountId, 'Media account not found', 'ACCOUNT_NOT_FOUND');
          return;
        }

        const account = Array.isArray(accountResult.data) ? accountResult.data[0] : accountResult.data;

        // Check if worker already exists
        const existingWorker = manager.getProcessStatus(account.providerId);
        if (existingWorker && existingWorker.status !== 'not_found') {
          emitWorkerEvent('worker_already_exists', mediaAccountId, {
            providerId: account.providerId,
            status: existingWorker.status,
            message: 'Worker already running'
          });
          return;
        }

        // Create the worker
        const result = manager.createProcess(account);
        
        socketLogger.info('Worker started via socket', {
          userId: socket.userId,
          mediaAccountId: mediaAccountId,
          providerId: account.providerId
        });

        emitWorkerEvent('worker_started', mediaAccountId, {
          providerId: account.providerId,
          status: result.state?.status || 'starting'
        });

      } catch (error) {
        socketLogger.error('Error starting worker:', error);
        emitWorkerError(socket.userId, `Failed to start worker: ${error.message}`, 'WORKER_START_ERROR');
      }
    });

    // Stop a worker
    socket.on('stop_worker', async (data = {}) => {
      try {
        const mediaAccountId = resolveMediaAccountId(data);
        
        if (!socket.permissions?.includes('worker_control')) {
          socketLogger.warn('Unauthorized stop_worker attempt', {
            userId: socket.userId,
            socketId: socket.id
          });
          emitWorkerError(socket.userId, 'Insufficient permissions for worker control', 'INSUFFICIENT_PERMISSIONS');
          return;
        }

        if (!mediaAccountId) {
          emitWorkerError(socket.userId, 'mediaAccountId is required', 'MISSING_ACCOUNT_ID');
          return;
        }

        // Check if user has access to this media account
        if (!socket.mediaAccountIds.includes(String(mediaAccountId))) {
          emitWorkerError(mediaAccountId, 'Worker does not belong to your workspaces', 'WORKSPACE_MISMATCH');
          return;
        }

        const { workerProcess, providerId } = findWorkerProcessByMediaAccount(mediaAccountId);

        if (!workerProcess) {
          emitWorkerError(mediaAccountId, 'Worker not found', 'WORKER_NOT_FOUND');
          return;
        }

        const result = manager.shutdown(providerId);
        
        socketLogger.info('Worker stopped via socket', {
          userId: socket.userId,
          mediaAccountId: mediaAccountId,
          providerId: providerId
        });

        emitWorkerEvent('worker_stopped', mediaAccountId, {
          providerId: providerId,
          status: result.status,
          message: result.message
        });

      } catch (error) {
        socketLogger.error('Error stopping worker:', error);
        emitWorkerError(socket.userId, `Failed to stop worker: ${error.message}`, 'WORKER_STOP_ERROR');
      }
    });

    // Pause a worker
    socket.on('pause_worker', async (data = {}) => {
      try {
        const normalized = normalizeWorkerEnvelope(data, 'pause_worker');
        const mediaAccountId = normalized.mediaAccountId;
        const message = normalized.data.message || data.message;
        
        if (!socket.permissions?.includes('worker_control')) {
          socketLogger.warn('Unauthorized pause_worker attempt', {
            userId: socket.userId,
            socketId: socket.id
          });
          emitWorkerError(socket.userId, 'Insufficient permissions for worker control', 'INSUFFICIENT_PERMISSIONS');
          return;
        }

        if (!mediaAccountId) {
          emitWorkerError(socket.userId, 'mediaAccountId is required', 'MISSING_ACCOUNT_ID');
          return;
        }

        // Check if user has access to this media account
        if (!socket.mediaAccountIds.includes(String(mediaAccountId))) {
          emitWorkerError(mediaAccountId, 'Worker does not belong to your workspaces', 'WORKSPACE_MISMATCH');
          return;
        }

        const { workerProcess, providerId } = findWorkerProcessByMediaAccount(mediaAccountId);

        if (!workerProcess) {
          emitWorkerError(mediaAccountId, 'Worker not found', 'WORKER_NOT_FOUND');
          return;
        }

        workerProcess.worker.postMessage({ 
          type: 'pause',
          message: message || 'Paused by user'
        });
        
        socketLogger.info('Worker paused via socket', {
          userId: socket.userId,
          mediaAccountId: mediaAccountId,
          providerId: providerId,
          pauseMessage: message
        });

        emitWorkerEvent('worker_paused', mediaAccountId, {
          providerId: providerId,
          message: message || 'Worker paused'
        });

      } catch (error) {
        socketLogger.error('Error pausing worker:', error);
        emitWorkerError(socket.userId, `Failed to pause worker: ${error.message}`, 'WORKER_PAUSE_ERROR');
      }
    });

    // Resume a worker
    socket.on('resume_worker', async (data = {}) => {
      try {
        const mediaAccountId = resolveMediaAccountId(data);
        
        if (!socket.permissions?.includes('worker_control')) {
          socketLogger.warn('Unauthorized resume_worker attempt', {
            userId: socket.userId,
            socketId: socket.id
          });
          emitWorkerError(socket.userId, 'Insufficient permissions for worker control', 'INSUFFICIENT_PERMISSIONS');
          return;
        }

        if (!mediaAccountId) {
          emitWorkerError(socket.userId, 'mediaAccountId is required', 'MISSING_ACCOUNT_ID');
          return;
        }

        // Check if user has access to this media account
        if (!socket.mediaAccountIds.includes(String(mediaAccountId))) {
          emitWorkerError(mediaAccountId, 'Worker does not belong to your workspaces', 'WORKSPACE_MISMATCH');
          return;
        }

        const { workerProcess, providerId } = findWorkerProcessByMediaAccount(mediaAccountId);

        if (!workerProcess) {
          emitWorkerError(mediaAccountId, 'Worker not found', 'WORKER_NOT_FOUND');
          return;
        }

        workerProcess.worker.postMessage({ type: 'resume' });
        
        socketLogger.info('Worker resumed via socket', {
          userId: socket.userId,
          mediaAccountId: mediaAccountId,
          providerId: providerId
        });

        emitWorkerEvent('worker_resumed', mediaAccountId, {
          providerId: providerId,
          message: 'Worker resumed'
        });

      } catch (error) {
        socketLogger.error('Error resuming worker:', error);
        emitWorkerError(socket.userId, `Failed to resume worker: ${error.message}`, 'WORKER_RESUME_ERROR');
      }
    });

    // Interrupt worker sleep/wakeup
    socket.on('interrupt_worker_sleep', async (data = {}) => {
      try {
        const mediaAccountId = resolveMediaAccountId(data);
        
        if (!socket.permissions?.includes('worker_control')) {
          socketLogger.warn('Unauthorized interrupt_worker_sleep attempt', {
            userId: socket.userId,
            socketId: socket.id
          });
          emitWorkerError(socket.userId, 'Insufficient permissions for worker control', 'INSUFFICIENT_PERMISSIONS');
          return;
        }

        if (!mediaAccountId) {
          emitWorkerError(socket.userId, 'mediaAccountId is required', 'MISSING_ACCOUNT_ID');
          return;
        }

        // Check if user has access to this media account
        if (!socket.mediaAccountIds.includes(String(mediaAccountId))) {
          emitWorkerError(mediaAccountId, 'Worker does not belong to your workspaces', 'WORKSPACE_MISMATCH');
          return;
        }

        const { workerProcess, providerId } = findWorkerProcessByMediaAccount(mediaAccountId);

        if (!workerProcess) {
          emitWorkerError(mediaAccountId, 'Worker not found', 'WORKER_NOT_FOUND');
          return;
        }

        // Send interrupt message to worker
        workerProcess.worker.postMessage({ 
          type: 'userInterrupt',
          submissionType: 'interrupt_sleep'
        });
        
        socketLogger.info('Worker sleep interrupted via socket', {
          userId: socket.userId,
          mediaAccountId: mediaAccountId,
          providerId: providerId
        });

        emitWorkerEvent('worker_sleep_interrupted', mediaAccountId, {
          providerId: providerId,
          message: 'Worker sleep interrupted successfully'
        });

      } catch (error) {
        socketLogger.error('Error interrupting worker sleep:', error);
        emitWorkerError(socket.userId, `Failed to interrupt worker sleep: ${error.message}`, 'WORKER_INTERRUPT_ERROR');
      }
    });

    // Remove a scheduled task from a specific tranche
    socket.on('remove_scheduled_task', async (data = {}) => {
      try {
        const mediaAccountId = resolveMediaAccountId(data);
        const trancheIndex = data.trancheIndex;
        const taskType = data.taskType;
        
        if (!socket.permissions?.includes('worker_control')) {
          socketLogger.warn('Unauthorized remove_scheduled_task attempt', {
            userId: socket.userId,
            socketId: socket.id
          });
          emitWorkerError(socket.userId, 'Insufficient permissions for worker control', 'INSUFFICIENT_PERMISSIONS');
          return;
        }

        if (!mediaAccountId) {
          emitWorkerError(socket.userId, 'mediaAccountId is required', 'MISSING_ACCOUNT_ID');
          return;
        }

        if (trancheIndex === undefined || trancheIndex === null || !taskType) {
          emitWorkerError(socket.userId, 'trancheIndex and taskType are required', 'MISSING_PARAMETERS');
          return;
        }

        if (!socket.mediaAccountIds.includes(String(mediaAccountId))) {
          emitWorkerError(mediaAccountId, 'Worker does not belong to your workspaces', 'WORKSPACE_MISMATCH');
          return;
        }

        const { workerProcess, providerId } = findWorkerProcessByMediaAccount(mediaAccountId);

        if (!workerProcess) {
          emitWorkerError(mediaAccountId, 'Worker not found', 'WORKER_NOT_FOUND');
          return;
        }

        workerProcess.worker.postMessage({
          type: 'removeTask',
          trancheIndex: trancheIndex,
          taskType: taskType
        });
        
        socketLogger.info('Remove task request sent to worker', {
          userId: socket.userId,
          mediaAccountId: mediaAccountId,
          providerId: providerId,
          trancheIndex: trancheIndex,
          taskType: taskType
        });

        emitWorkerEvent('task_removed', mediaAccountId, {
          providerId: providerId,
          trancheIndex: trancheIndex,
          taskType: taskType,
          message: `Task ${taskType} removed from tranche #${trancheIndex + 1}`
        });

      } catch (error) {
        socketLogger.error('Error removing scheduled task:', error);
        emitWorkerError(socket.userId, `Failed to remove task: ${error.message}`, 'REMOVE_TASK_ERROR');
      }
    });

    // Get worker schedule for the day
    socket.on('get_schedule', async (data = {}) => {
      try {
        const mediaAccountId = resolveMediaAccountId(data);

        if (!socket.permissions?.includes('process_status')) {
          emitWorkerError(socket.userId, 'Insufficient permissions', 'INSUFFICIENT_PERMISSIONS');
          return;
        }

        if (!mediaAccountId) {
          emitWorkerError(socket.userId, 'mediaAccountId is required', 'MISSING_ACCOUNT_ID');
          return;
        }

        if (!socket.mediaAccountIds.includes(String(mediaAccountId))) {
          emitWorkerError(mediaAccountId, 'Account does not belong to your workspaces', 'WORKSPACE_MISMATCH');
          return;
        }

        const { workerProcess } = findWorkerProcessByMediaAccount(mediaAccountId);

        if (!workerProcess) {
          // Worker not running — return empty schedule
          emitWorkerEvent('schedule_response', mediaAccountId, {
            schedule: [],
            status: 'not_running',
            message: 'Worker is not running'
          });
          return;
        }

        // Ask the worker for its current schedule via a one-shot message/response
        const schedulePromise = new Promise((resolve) => {
          const timeout = setTimeout(() => resolve({ schedule: [], status: 'timeout' }), 5000);

          const onMessage = (msg) => {
            if (msg.type === 'scheduleData' && String(msg.mediaAccountId) === String(mediaAccountId)) {
              clearTimeout(timeout);
              workerProcess.worker.removeListener('message', onMessage);
              resolve(msg);
            }
          };
          workerProcess.worker.on('message', onMessage);
        });

        workerProcess.worker.postMessage({ type: 'getSchedule' });

        const result = await schedulePromise;

        emitWorkerEvent('schedule_response', mediaAccountId, {
          schedule: result.schedule || [],
          workerStatus: workerProcess.state?.status,
          currentTask: result.currentTask || null,
          tranchesRemaining: result.tranchesRemaining || 0,
          impromptuTasks: result.impromptuTasks || 0,
        });

        socketLogger.info('Schedule retrieved via socket', {
          userId: socket.userId,
          mediaAccountId,
          tranchesRemaining: result.tranchesRemaining || 0
        });
      } catch (error) {
        socketLogger.error('Error getting schedule:', error);
        emitWorkerError(socket.userId, `Failed to get schedule: ${error.message}`, 'SCHEDULE_ERROR');
      }
    });

    // Get account activity data (scheduled posts, campaigns) from DB
    socket.on('get_account_activity', async (data = {}) => {
      try {
        const mediaAccountId = resolveMediaAccountId(data);

        if (!socket.permissions?.includes('process_status')) {
          emitWorkerError(socket.userId, 'Insufficient permissions', 'INSUFFICIENT_PERMISSIONS');
          return;
        }

        if (!mediaAccountId) {
          emitWorkerError(socket.userId, 'mediaAccountId is required', 'MISSING_ACCOUNT_ID');
          return;
        }

        if (!socket.mediaAccountIds.includes(String(mediaAccountId))) {
          emitWorkerError(mediaAccountId, 'Account does not belong to your workspaces', 'WORKSPACE_MISMATCH');
          return;
        }

        // Fetch scheduled posts (not yet posted)
        const scheduledPostsQuery = {
          text: `SELECT id, text, "postDate", timezone, "externalLink", "asOrganization", provider, "createdAt"
                 FROM "scheduled_posts"
                 WHERE "mediaAccountId" = $1 AND posted IS NULL
                 ORDER BY "postDate" ASC`,
          values: [mediaAccountId]
        };

        // Fetch completed posts
        const completedPostsQuery = {
          text: `SELECT id, text, "postDate", posted, "externalLink", "asOrganization", provider, "createdAt"
                 FROM "scheduled_posts"
                 WHERE "mediaAccountId" = $1 AND posted IS NOT NULL
                 ORDER BY posted DESC
                 LIMIT 20`,
          values: [mediaAccountId]
        };

        // Fetch active message campaigns (SN)
        const activeCampaignsQuery = {
           text: `SELECT campaign.id, campaign."scheduledDate", campaign."isActive", campaign."isCompleted",
               campaign."searchName", campaign."formState", campaign."messageName", campaign."wordCount"
             FROM (
               SELECT snr.id, snr."scheduledDate", snr."isActive", snr."isCompleted",
                 sns.name as "searchName", sns."formState",
                 cm.name as "messageName", cm."wordCount"
               FROM "snpeoplesearch_connectionmessage" snr
               JOIN "snpeoplesearch" sns ON sns.id = snr."peopleSearchId"
               JOIN "connectionmessage" cm ON cm.id = snr."connectionMessageId"
               WHERE snr."mediaAccountId" = $1 AND snr."isActive" = TRUE AND snr."isCompleted" = FALSE

               UNION ALL

               SELECT slr.id, slr."scheduledDate", slr."isActive", slr."isCompleted",
                 sns.name as "searchName", sns."formState",
                 'LLM Generated' as "messageName", 0 as "wordCount"
               FROM "snpeoplesearch_llmoutreach" slr
               JOIN "snpeoplesearch" sns ON sns.id = slr."peopleSearchId"
               WHERE slr."mediaAccountId" = $1 AND slr."isActive" = TRUE AND slr."isCompleted" = FALSE

               UNION ALL

               SELECT clr.id, clr."scheduledDate", clr."isActive", clr."isCompleted",
                 cps.name as "searchName", cps."formState",
                 'LLM Generated' as "messageName", 0 as "wordCount"
               FROM "cpeoplesearch_llmoutreach" clr
               JOIN "cpeoplesearch" cps ON cps.id = clr."peopleSearchId"
               WHERE clr."mediaAccountId" = $1 AND clr."isActive" = TRUE AND clr."isCompleted" = FALSE
             ) campaign
             ORDER BY campaign."scheduledDate" ASC`,
          values: [mediaAccountId]
        };

        // Fetch completed message campaigns (SN)
        const completedCampaignsQuery = {
           text: `SELECT campaign.id, campaign."scheduledDate", campaign."isActive", campaign."isCompleted", campaign."updatedAt",
               campaign."searchName", campaign."formState", campaign."messageName", campaign."wordCount"
             FROM (
               SELECT snr.id, snr."scheduledDate", snr."isActive", snr."isCompleted", snr."updatedAt",
                 sns.name as "searchName", sns."formState",
                 cm.name as "messageName", cm."wordCount"
               FROM "snpeoplesearch_connectionmessage" snr
               JOIN "snpeoplesearch" sns ON sns.id = snr."peopleSearchId"
               JOIN "connectionmessage" cm ON cm.id = snr."connectionMessageId"
               WHERE snr."mediaAccountId" = $1 AND snr."isCompleted" = TRUE

               UNION ALL

               SELECT slr.id, slr."scheduledDate", slr."isActive", slr."isCompleted", slr."updatedAt",
                 sns.name as "searchName", sns."formState",
                 'LLM Generated' as "messageName", 0 as "wordCount"
               FROM "snpeoplesearch_llmoutreach" slr
               JOIN "snpeoplesearch" sns ON sns.id = slr."peopleSearchId"
               WHERE slr."mediaAccountId" = $1 AND slr."isCompleted" = TRUE

               UNION ALL

               SELECT clr.id, clr."scheduledDate", clr."isActive", clr."isCompleted", clr."updatedAt",
                 cps.name as "searchName", cps."formState",
                 'LLM Generated' as "messageName", 0 as "wordCount"
               FROM "cpeoplesearch_llmoutreach" clr
               JOIN "cpeoplesearch" cps ON cps.id = clr."peopleSearchId"
               WHERE clr."mediaAccountId" = $1 AND clr."isCompleted" = TRUE
             ) campaign
             ORDER BY campaign."updatedAt" DESC
             LIMIT 20`,
          values: [mediaAccountId]
        };

        // Fetch inactive (paused) campaigns — not active and not completed
        const inactiveCampaignsQuery = {
           text: `SELECT campaign.id, campaign."scheduledDate", campaign."isActive", campaign."isCompleted",
               campaign."searchName", campaign."formState", campaign."messageName", campaign."wordCount"
             FROM (
               SELECT snr.id, snr."scheduledDate", snr."isActive", snr."isCompleted",
                 sns.name as "searchName", sns."formState",
                 cm.name as "messageName", cm."wordCount"
               FROM "snpeoplesearch_connectionmessage" snr
               JOIN "snpeoplesearch" sns ON sns.id = snr."peopleSearchId"
               JOIN "connectionmessage" cm ON cm.id = snr."connectionMessageId"
               WHERE snr."mediaAccountId" = $1 AND snr."isActive" = FALSE AND snr."isCompleted" = FALSE

               UNION ALL

               SELECT slr.id, slr."scheduledDate", slr."isActive", slr."isCompleted",
                 sns.name as "searchName", sns."formState",
                 'LLM Generated' as "messageName", 0 as "wordCount"
               FROM "snpeoplesearch_llmoutreach" slr
               JOIN "snpeoplesearch" sns ON sns.id = slr."peopleSearchId"
               WHERE slr."mediaAccountId" = $1 AND slr."isActive" = FALSE AND slr."isCompleted" = FALSE

               UNION ALL

               SELECT clr.id, clr."scheduledDate", clr."isActive", clr."isCompleted",
                 cps.name as "searchName", cps."formState",
                 'LLM Generated' as "messageName", 0 as "wordCount"
               FROM "cpeoplesearch_llmoutreach" clr
               JOIN "cpeoplesearch" cps ON cps.id = clr."peopleSearchId"
               WHERE clr."mediaAccountId" = $1 AND clr."isActive" = FALSE AND clr."isCompleted" = FALSE
             ) campaign
             ORDER BY campaign."scheduledDate" ASC`,
          values: [mediaAccountId]
        };

        const [scheduledPosts, completedPosts, activeCampaigns, completedCampaigns, inactiveCampaigns] = await Promise.all([
          rawQuery(scheduledPostsQuery, socketLogger),
          rawQuery(completedPostsQuery, socketLogger),
          rawQuery(activeCampaignsQuery, socketLogger),
          rawQuery(completedCampaignsQuery, socketLogger),
          rawQuery(inactiveCampaignsQuery, socketLogger),
        ]);

        // Fetch notifications from worker's SQLite via manager
        let notifications = [];
        if (manager) {
          try {
            notifications = await manager.requestNotifications(mediaAccountId);
          } catch (notifErr) {
            socketLogger.warn('Failed to fetch notifications from worker', { error: notifErr.message });
          }
        }

        emitWorkerEvent('account_activity_response', mediaAccountId, {
          scheduledPosts: scheduledPosts?.data || [],
          completedPosts: completedPosts?.data || [],
          activeCampaigns: activeCampaigns?.data || [],
          completedCampaigns: completedCampaigns?.data || [],
          inactiveCampaigns: inactiveCampaigns?.data || [],
          notifications,
        });

        socketLogger.info('Account activity retrieved via socket', {
          userId: socket.userId,
          mediaAccountId,
          scheduledPosts: scheduledPosts?.data?.length || 0,
          completedPosts: completedPosts?.data?.length || 0,
          activeCampaigns: activeCampaigns?.data?.length || 0,
          completedCampaigns: completedCampaigns?.data?.length || 0,
          inactiveCampaigns: inactiveCampaigns?.data?.length || 0,
          notifications: notifications?.length || 0,
        });
      } catch (error) {
        socketLogger.error('Error getting account activity:', error);
        emitWorkerError(socket.userId, `Failed to get account activity: ${error.message}`, 'ACCOUNT_ACTIVITY_ERROR');
      }
    });

    // Get notifications for a worker
    socket.on('get_notifications', async (data = {}) => {
      try {
        const mediaAccountId = resolveMediaAccountId(data);
        
        if (!socket.permissions?.includes('process_status')) {
          socketLogger.warn('Unauthorized get_notifications attempt', {
            userId: socket.userId,
            socketId: socket.id
          });
          emitWorkerError(socket.userId, 'Insufficient permissions', 'INSUFFICIENT_PERMISSIONS');
          return;
        }

        if (!mediaAccountId) {
          emitWorkerError(socket.userId, 'mediaAccountId is required', 'MISSING_ACCOUNT_ID');
          return;
        }

        // Check if user has access to this media account
        if (!socket.mediaAccountIds.includes(String(mediaAccountId))) {
          emitWorkerError(mediaAccountId, 'Account does not belong to your workspaces', 'WORKSPACE_MISMATCH');
          return;
        }

        // Find worker by mediaAccountID to get providerId
        let providerId = null;
        for (const [id, process] of manager.processes.entries()) {
          if (String(process.mediaAccountID) === String(mediaAccountId)) {
            providerId = id;
            break;
          }
        }

        // Get notifications from PostgreSQL (using providerId if found, or directly query by mediaAccountId)
        const { readRecord } = require('../utilities/database/postgres/queries/CorePgCRUD');
        const query = providerId ? { worker_id: providerId } : { media_account_id: mediaAccountId };
        const notificationsResult = await readRecord('notifications', query, socketLogger);
        
        const notifications = notificationsResult?.data || [];
        
        socketLogger.info('Notifications retrieved via socket', {
          userId: socket.userId,
          mediaAccountId: mediaAccountId,
          providerId: providerId || 'not_running',
          count: notifications.length
        });

        emitWorkerEvent('notification', mediaAccountId, {
          providerId: providerId,
          notifications: Array.isArray(notifications) ? notifications : [notifications].filter(Boolean)
        });

      } catch (error) {
        socketLogger.error('Error getting notifications:', error);
        emitWorkerError(socket.userId, `Failed to get notifications: ${error.message}`, 'NOTIFICATIONS_ERROR');
      }
    });

    // Get incidents for a worker
    socket.on('get_incidents', async (data = {}) => {
      try {
        const mediaAccountId = resolveMediaAccountId(data);
        const type = data.type || normalizeWorkerEnvelope(data).data.type;
        
        if (!socket.permissions?.includes('process_status')) {
          socketLogger.warn('Unauthorized get_incidents attempt', {
            userId: socket.userId,
            socketId: socket.id
          });
          emitWorkerError(socket.userId, 'Insufficient permissions', 'INSUFFICIENT_PERMISSIONS');
          return;
        }

        if (!mediaAccountId) {
          emitWorkerError(socket.userId, 'mediaAccountId is required', 'MISSING_ACCOUNT_ID');
          return;
        }

        // Check if user has access to this media account
        if (!socket.mediaAccountIds.includes(String(mediaAccountId))) {
          emitWorkerError(mediaAccountId, 'Account does not belong to your workspaces', 'WORKSPACE_MISMATCH');
          return;
        }

        // Get incidents from PostgreSQL
        const query = type 
          ? { mediaAccountId: mediaAccountId, type: type }
          : { mediaAccountId: mediaAccountId };
          
        const incidentsResult = await readRecord('IncidentTracker', query, socketLogger);
        
        const incidents = incidentsResult?.data || [];
        
        socketLogger.info('Incidents retrieved via socket', {
          userId: socket.userId,
          mediaAccountId: mediaAccountId,
          type: type || 'all',
          count: incidents.length
        });

        emitWorkerEvent('incidents', mediaAccountId, {
          incidents: Array.isArray(incidents) ? incidents : [incidents].filter(Boolean)
        });

      } catch (error) {
        socketLogger.error('Error getting incidents:', error);
        emitWorkerError(socket.userId, `Failed to get incidents: ${error.message}`, 'INCIDENTS_ERROR');
      }
    });

    // Heartbeat response handler
    socket.on('pong', (data) => {
      const latency = Date.now() - data.timestamp;
      socketLogger.debug('Heartbeat received', {
        userId: socket.userId,
        socketId: socket.id,
        latency: `${latency}ms`
      });
    });

    // Enhanced error handling
    socket.on('error', (error) => {
      socketLogger.error('Socket error occurred', {
        userId: socket.userId,
        socketId: socket.id,
        error: error.message,
        stack: error.stack
      });
    });

    // Production-ready disconnect handler
    socket.on('disconnect', (reason) => {
      const disconnectTime = new Date().toISOString();
      const sessionDuration = Date.now() - new Date(connectTime).getTime();
      
      // Cleanup connection count
      const currentCount = connectionCounts.get(clientIP) || 1;
      if (currentCount <= 1) {
        connectionCounts.delete(clientIP);
      } else {
        connectionCounts.set(clientIP, currentCount - 1);
      }
      
      // Cleanup heartbeat interval
      const interval = heartbeatIntervals.get(socket.id);
      if (interval) {
        clearInterval(interval);
        heartbeatIntervals.delete(socket.id);
      }

      // Don't log if shutting down - streams may be closed
      if (!shutdownState.isShuttingDown()) {
        socketLogger.info('User disconnected - Production logging', {
          userId: socket.userId,
          socketId: socket.id,
          reason: reason,
          sessionDuration: `${Math.round(sessionDuration / 1000)}s`,
          disconnectTime: disconnectTime,
          totalConnections: io.engine.clientsCount
        });
      }
    });

    // Handle client disconnection timeout
    socket.on('disconnect_timeout', () => {
      socketLogger.warn('Socket disconnect timeout', {
        userId: socket.userId,
        socketId: socket.id
      });
    });
  });

  return io;
}

/**
 * Get the Socket.IO instance if already initialized
 * @returns {Object|null} - The Socket.IO instance or null if not initialized
 */
function getIO() {
  if (!io) {
    logger.warn('Socket.IO has not been initialized yet');
    return null;
  }
  return io;
}

/**
 * Get the WorkerManager instance if already initialized
 * @returns {Object|null} - The WorkerManager instance or null if not initialized
 */
function getManager() {
  if (!manager) {
    logger.warn('WorkerManager has not been initialized yet');
    return null;
  }
  return manager;
}

/**
 * Get comprehensive socket server statistics for monitoring
 * @returns {Object} - Server statistics and metrics
 */
function getSocketStats() {
  if (!io) {
    return { error: 'Socket.IO not initialized' };
  }

  return {
    connectedClients: io.engine.clientsCount,
    totalConnections: connectionCounts.size,
    activeHeartbeats: heartbeatIntervals.size,
    connectionsPerIP: Object.fromEntries(connectionCounts),
    serverUptime: process.uptime(),
    memoryUsage: process.memoryUsage(),
    timestamp: new Date().toISOString()
  };
}

/**
 * Broadcast message to all clients in a workspace with error handling
 * @param {string} workspaceId - Target workspace ID
 * @param {string} event - Event name
 * @param {Object} data - Data to send
 * @returns {boolean} - Success status
 */
function broadcastToWorkspace(workspaceId, event, data) {
  try {
    if (!io) {
      logger.error('Cannot broadcast - Socket.IO not initialized');
      return false;
    }

    const room = `workspace_${workspaceId}`;
    const clientsInRoom = io.sockets.adapter.rooms.get(room);
    
    if (!clientsInRoom || clientsInRoom.size === 0) {
      logger.warn(`No clients found in workspace room: ${room}`);
      return false;
    }

    io.to(room).emit(event, {
      ...data,
      timestamp: new Date().toISOString(),
      workspaceId: workspaceId
    });

    logger.debug(`Broadcasted to workspace`, {
      workspaceId: workspaceId,
      event: event,
      clientCount: clientsInRoom.size
    });

    return true;
  } catch (error) {
    logger.error('Error broadcasting to workspace:', error);
    return false;
  }
}

/**
 * Send message to specific user with error handling
 * @param {string} userId - Target user ID
 * @param {string} event - Event name
 * @param {Object} data - Data to send
 * @returns {boolean} - Success status
 */
function sendToUser(userId, event, data) {
  try {
    if (!io) {
      logger.error('Cannot send to user - Socket.IO not initialized');
      return false;
    }

    const room = `user_${userId}`;
    const clientsInRoom = io.sockets.adapter.rooms.get(room);
    
    if (!clientsInRoom || clientsInRoom.size === 0) {
      logger.warn(`User not connected: ${userId}`);
      return false;
    }

    io.to(room).emit(event, {
      ...data,
      timestamp: new Date().toISOString(),
      userId: userId
    });

    logger.debug(`Message sent to user`, {
      userId: userId,
      event: event
    });

    return true;
  } catch (error) {
    logger.error('Error sending message to user:', error);
    return false;
  }
}

/**
 * Gracefully shutdown socket server
 * @returns {Promise} - Shutdown promise
 */
function shutdown() {
  return new Promise((resolve) => {
    if (!io) {
      logger.info('Socket.IO already shutdown or not initialized');
      return resolve();
    }

    logger.info('Starting socket server graceful shutdown...');

    // Clear all heartbeat intervals
    heartbeatIntervals.forEach((interval, socketId) => {
      clearInterval(interval);
      logger.debug(`Cleared heartbeat interval for socket: ${socketId}`);
    });
    heartbeatIntervals.clear();

    // Notify all clients about shutdown
    io.emit('serverShutdown', {
      message: 'Server is shutting down',
      timestamp: new Date().toISOString()
    });

    // Close all socket connections
    io.close(() => {
      logger.info('Socket.IO server closed successfully');
      
      // Clear connection tracking
      connectionCounts.clear();
      
      // Reset instances
      io = null;
      manager = null;
      
      resolve();
    });

    // Force close after timeout
    setTimeout(() => {
      logger.warn('Force closing socket server after timeout');
      if (io) {
        io.close();
        io = null;
        manager = null;
      }
      resolve();
    }, 5000);
  });
}

module.exports = {
  initializeSocketIO,
  getIO,
  getManager,
  getSocketStats,
  broadcastToWorkspace,
  sendToUser,
  shutdown
};
