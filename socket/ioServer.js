const socketIo = require('socket.io');
const config = require('@config');
const { authenticateSocket } = require('./socket-auth-middleware');
const WorkerManager = require('../worker_classes/workerManager');
const { AppLogger } = require('../utilities/winston/winston');
const shutdownState = require('../utilities/shutdown');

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
          workspaceId: socket.workspaceId,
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
  io.on('connection', (socket) => {
    const clientIP = socket.handshake.address;
    const connectTime = new Date().toISOString();
    
    // Update connection count for DoS protection
    const currentCount = connectionCounts.get(clientIP) || 0;
    connectionCounts.set(clientIP, currentCount + 1);
    
    socketLogger.info(`User connected - Production logging`, {
      userId: socket.userId,
      socketId: socket.id,
      workspaceId: socket.workspaceId,
      clientIP: clientIP,
      userAgent: socket.handshake.headers['user-agent'],
      connectTime: connectTime,
      totalConnections: io.engine.clientsCount
    });
    
    // Set socket timeout
    socket.timeout(SOCKET_TIMEOUT);
    
    // Join user to secure rooms with validation
    try {
      const workspaceRoom = `workspace_${socket.workspaceId}`;
      const userRoom = `user_${socket.userId}`;
      
      socket.join(workspaceRoom);
      socket.join(userRoom);
      
      socketLogger.info(`Socket joined rooms`, {
        userId: socket.userId,
        socketId: socket.id,
        workspaceRoom: workspaceRoom,
        userRoom: userRoom
      });
      
      // Send connection success with user info
      socket.emit('connectionEstablished', {
        socketId: socket.id,
        userId: socket.userId,
        workspaceId: socket.workspaceId,
        serverTime: connectTime,
        permissions: socket.permissions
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
        workspaceId: String(socket.workspaceId),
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
          emitWorkerError(payload.id || socket.workspaceId, 'Insufficient permissions', 'INSUFFICIENT_PERMISSIONS');
          return;
        }

        const requestedId = payload.id;
        if (!requestedId) {
          emitWorkerError(socket.workspaceId, 'Missing required field: id', 'MISSING_ID');
          return;
        }

        if (String(requestedId) === String(socket.workspaceId)) {
          const accounts = manager.getProcessesByWorkspace(socket.workspaceId) || [];
          emitWorkerEvent('workspace_updated', socket.workspaceId, {
            accounts,
            workspaceId: socket.workspaceId
          });
          return;
        }

        const processStatus = manager.getProcessByMediaAccount(socket.workspaceId, requestedId);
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
        emitWorkerError(payload.id || socket.workspaceId, 'Failed to process worker request', 'WORKER_REQUEST_ERROR');
      }
    });

    socket.on('worker:requestAll', async (payload = {}) => {
      try {
        if (!socket.permissions?.includes('process_status')) {
          emitWorkerError(socket.workspaceId, 'Insufficient permissions', 'INSUFFICIENT_PERMISSIONS');
          return;
        }

        const ids = Array.isArray(payload.ids) ? payload.ids : [];
        if (ids.length === 0) {
          emitWorkerError(socket.workspaceId, 'Missing required field: ids[]', 'MISSING_IDS');
          return;
        }

        const processStatuses = manager.getProcessesByMediaAccounts(socket.workspaceId, ids);
        const statusById = new Map(
          processStatuses.map((process) => [String(process.mediaAccountId), process])
        );

        ids.forEach((id) => {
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
        emitWorkerError(socket.workspaceId, 'Failed to process worker batch request', 'WORKER_REQUEST_ALL_ERROR');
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
          emitWorkerError(socket.workspaceId, 'Insufficient permissions for workspace data', 'INSUFFICIENT_PERMISSIONS');
          return;
        }

        const accounts = manager.getProcessesByWorkspace(socket.workspaceId);
        
        if (!accounts || accounts.length === 0) {
          emitWorkerEvent('workspace_updated', socket.workspaceId, { accounts: [], message: 'No processes found' });
          return;
        }

        const accountStatuses = accounts.map((account) => ({
          id: account.mediaAccountId || account.id,
          mediaAccountId: account.mediaAccountId || account.id,
          status: account.status,
          lastUpdate: account.lastUpdate || new Date().toISOString(),
          processCount: account.processCount || 0
        }));

        emitWorkerEvent('workspace_updated', socket.workspaceId, {
          accounts: accountStatuses,
          workspaceId: socket.workspaceId
        });

        socketLogger.debug('Workspace data sent', {
          userId: socket.userId,
          workspaceId: socket.workspaceId,
          accountCount: accountStatuses.length
        });

      } catch (error) {
        socketLogger.error('Error handling workspaceData request:', error);
        emitWorkerError(socket.workspaceId, 'Failed to retrieve workspace data', 'WORKSPACE_DATA_ERROR');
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
          emitWorkerError(socket.workspaceId, 'Insufficient permissions for workspace data', 'INSUFFICIENT_PERMISSIONS');
          return;
        }

        const accounts = manager.getProcessesByWorkspace(socket.workspaceId);
        
        if (!accounts || accounts.length === 0) {
          emitWorkerEvent('workspace_updated', socket.workspaceId, { accounts: [], message: 'No processes found' });
          return;
        }

        const accountStatuses = accounts.map((account) => ({
          id: account.mediaAccountId || account.id,
          mediaAccountId: account.mediaAccountId || account.id,
          status: account.status,
          lastUpdate: account.lastUpdate || new Date().toISOString(),
          processCount: account.processCount || 0
        }));

        emitWorkerEvent('workspace_updated', socket.workspaceId, {
          accounts: accountStatuses,
          workspaceId: socket.workspaceId
        });

        socketLogger.debug('Workspace data sent', {
          userId: socket.userId,
          workspaceId: socket.workspaceId,
          accountCount: accountStatuses.length
        });

      } catch (error) {
        socketLogger.error('Error handling workspaceData request:', error);
        emitWorkerError(socket.workspaceId, 'Failed to retrieve workspace data', 'WORKSPACE_DATA_ERROR');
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
        emitWorkerError(socket.workspaceId, 'Rate limit exceeded for testing requests', 'RATE_LIMIT_EXCEEDED');
        return;
      }
      
      // Reset counter after window
      setTimeout(() => {
        testingRequestCount = Math.max(0, testingRequestCount - 1);
      }, testingWindowMs);

      emitWorkerEvent('testing', socket.workspaceId, {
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
          emitWorkerEvent('search_linkedin_id_response', mediaAccountId || socket.workspaceId, {
            uuid: uuid || 'unknown',
            status: 'error',
            message: 'Missing required fields (uuid, workspaceId, userId, parameterType, keyword, mediaAccountId)'
          });
          return;
        }

        // Validate user has access to this workspace
        socketLogger.info('Workspace validation debug', {
          socketWorkspaceId: socket.workspaceId,
          socketWorkspaceIdType: typeof socket.workspaceId,
          requestedWorkspaceId: workspaceId,
          requestedWorkspaceIdType: typeof workspaceId,
          areEqual: socket.workspaceId === workspaceId,
          userId: socket.userId,
          uuid
        });
        
        if (socket.workspaceId !== workspaceId) {
          socketLogger.warn('LinkedIn search access denied - workspace mismatch', {
            userId: socket.userId,
            socketWorkspaceId: socket.workspaceId,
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
        emitWorkerEvent('search_linkedin_id_response', input?.mediaAccountId || input?.mediaAccount || socket.workspaceId, {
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
          emitWorkerEvent('sn_people_search_response', mediaAccountId || socket.workspaceId, {
            uuid: uuid || 'unknown',
            status: 'error',
            message: 'Missing required fields (uuid, workspaceId, userId, searchParams, mediaAccountId)'
          });
          return;
        }

        // Validate user has access to this workspace
        if (socket.workspaceId !== workspaceId) {
          socketLogger.warn('LinkedIn people search access denied - workspace mismatch', {
            userId: socket.userId,
            socketWorkspaceId: socket.workspaceId,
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
        emitWorkerEvent('sn_people_search_response', input?.mediaAccountId || input?.mediaAccount || socket.workspaceId, {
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
          emitWorkerEvent('invite_test_response', mediaAccountId || socket.workspaceId, {
            uuid: uuid || 'unknown',
            status: 'error',
            message: 'Missing required fields (uuid, workspaceId, userId, mediaAccountId)'
          });
          return;
        }

        // Validate user has access to this workspace
        socketLogger.info('Workspace validation debug - test_invite', {
          socketWorkspaceId: socket.workspaceId,
          socketWorkspaceIdType: typeof socket.workspaceId,
          requestedWorkspaceId: workspaceId,
          requestedWorkspaceIdType: typeof workspaceId,
          areEqual: socket.workspaceId === workspaceId,
          userId: socket.userId,
          uuid
        });
        
        if (socket.workspaceId !== workspaceId) {
          socketLogger.warn('Test invite access denied - workspace mismatch', {
            userId: socket.userId,
            socketWorkspaceId: socket.workspaceId,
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
        emitWorkerEvent('invite_test_response', input?.mediaAccountId || input?.mediaAccount || socket.workspaceId, {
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
          emitWorkerEvent('connection_request_response', mediaAccountId || socket.workspaceId, {
            uuid: uuid || 'unknown',
            status: 'error',
            message: 'Missing required fields (uuid, workspaceId, userId, mediaAccountId)'
          });
          return;
        }

        if (socket.workspaceId !== workspaceId) {
          socketLogger.warn('Connection request access denied - workspace mismatch', {
            userId: socket.userId,
            socketWorkspaceId: socket.workspaceId,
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
        emitWorkerEvent('connection_request_response', input?.mediaAccountId || input?.mediaAccount || socket.workspaceId, {
          uuid: input.uuid || 'unknown',
          status: 'error',
          message: 'Internal server error'
        });
      }
    };

    // Legacy listeners kept for backward compatibility
    socket.on('search_linkedin_id', handleSearchLinkedinId);
    socket.on('sn_people_search', handleSnPeopleSearch);
    socket.on('test_invite', handleInviteTest);
    socket.on('connection_request', handleConnectionRequest);

    socket.on('action:submit', async (payload = {}) => {
      const normalized = normalizeWorkerEnvelope(payload);
      const actionType = normalized.type;
      const actionPayload = {
        ...payload,
        ...normalized.data,
        mediaAccountId: normalized.mediaAccountId || payload.mediaAccountId || payload.mediaAccount || payload.id
      };

      if (!actionType) {
        emitWorkerError(actionPayload.mediaAccountId || socket.workspaceId, 'Missing required field: type', 'MISSING_ACTION_TYPE');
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
        default:
          emitWorkerError(
            actionPayload.mediaAccountId || socket.workspaceId,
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
            socketId: socket.id,
            workspaceId: socket.workspaceId
          });
          emitWorkerError(socket.workspaceId, 'Insufficient permissions for worker control', 'INSUFFICIENT_PERMISSIONS');
          return;
        }

        if (!mediaAccountId) {
          emitWorkerError(socket.workspaceId, 'mediaAccountId is required', 'MISSING_ACCOUNT_ID');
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

        // Check if account belongs to user's workspace
        if (account.workspaceId !== socket.workspaceId) {
          socketLogger.warn('Unauthorized worker start attempt - wrong workspace', {
            userId: socket.userId,
            accountWorkspace: account.workspaceId,
            userWorkspace: socket.workspaceId
          });
          emitWorkerError(mediaAccountId, 'Account does not belong to your workspace', 'WORKSPACE_MISMATCH');
          return;
        }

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
        emitWorkerError(socket.workspaceId, `Failed to start worker: ${error.message}`, 'WORKER_START_ERROR');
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
          emitWorkerError(socket.workspaceId, 'Insufficient permissions for worker control', 'INSUFFICIENT_PERMISSIONS');
          return;
        }

        if (!mediaAccountId) {
          emitWorkerError(socket.workspaceId, 'mediaAccountId is required', 'MISSING_ACCOUNT_ID');
          return;
        }

        const { workerProcess, providerId } = findWorkerProcessByMediaAccount(mediaAccountId);

        if (!workerProcess) {
          emitWorkerError(mediaAccountId, 'Worker not found', 'WORKER_NOT_FOUND');
          return;
        }

        if (workerProcess.workspaceId !== socket.workspaceId) {
          socketLogger.warn('Unauthorized worker stop attempt - wrong workspace', {
            userId: socket.userId,
            workerWorkspace: workerProcess.workspaceId,
            userWorkspace: socket.workspaceId
          });
          emitWorkerError(mediaAccountId, 'Worker does not belong to your workspace', 'WORKSPACE_MISMATCH');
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
        emitWorkerError(socket.workspaceId, `Failed to stop worker: ${error.message}`, 'WORKER_STOP_ERROR');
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
          emitWorkerError(socket.workspaceId, 'Insufficient permissions for worker control', 'INSUFFICIENT_PERMISSIONS');
          return;
        }

        if (!mediaAccountId) {
          emitWorkerError(socket.workspaceId, 'mediaAccountId is required', 'MISSING_ACCOUNT_ID');
          return;
        }

        const { workerProcess, providerId } = findWorkerProcessByMediaAccount(mediaAccountId);

        if (!workerProcess) {
          emitWorkerError(mediaAccountId, 'Worker not found', 'WORKER_NOT_FOUND');
          return;
        }

        if (workerProcess.workspaceId !== socket.workspaceId) {
          socketLogger.warn('Unauthorized worker pause attempt - wrong workspace', {
            userId: socket.userId,
            workerWorkspace: workerProcess.workspaceId,
            userWorkspace: socket.workspaceId
          });
          emitWorkerError(mediaAccountId, 'Worker does not belong to your workspace', 'WORKSPACE_MISMATCH');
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
        emitWorkerError(socket.workspaceId, `Failed to pause worker: ${error.message}`, 'WORKER_PAUSE_ERROR');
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
          emitWorkerError(socket.workspaceId, 'Insufficient permissions for worker control', 'INSUFFICIENT_PERMISSIONS');
          return;
        }

        if (!mediaAccountId) {
          emitWorkerError(socket.workspaceId, 'mediaAccountId is required', 'MISSING_ACCOUNT_ID');
          return;
        }

        const { workerProcess, providerId } = findWorkerProcessByMediaAccount(mediaAccountId);

        if (!workerProcess) {
          emitWorkerError(mediaAccountId, 'Worker not found', 'WORKER_NOT_FOUND');
          return;
        }

        if (workerProcess.workspaceId !== socket.workspaceId) {
          socketLogger.warn('Unauthorized worker resume attempt - wrong workspace', {
            userId: socket.userId,
            workerWorkspace: workerProcess.workspaceId,
            userWorkspace: socket.workspaceId
          });
          emitWorkerError(mediaAccountId, 'Worker does not belong to your workspace', 'WORKSPACE_MISMATCH');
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
        emitWorkerError(socket.workspaceId, `Failed to resume worker: ${error.message}`, 'WORKER_RESUME_ERROR');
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
          emitWorkerError(socket.workspaceId, 'Insufficient permissions for worker control', 'INSUFFICIENT_PERMISSIONS');
          return;
        }

        if (!mediaAccountId) {
          emitWorkerError(socket.workspaceId, 'mediaAccountId is required', 'MISSING_ACCOUNT_ID');
          return;
        }

        const { workerProcess, providerId } = findWorkerProcessByMediaAccount(mediaAccountId);

        if (!workerProcess) {
          emitWorkerError(mediaAccountId, 'Worker not found', 'WORKER_NOT_FOUND');
          return;
        }

        if (workerProcess.workspaceId !== socket.workspaceId) {
          socketLogger.warn('Unauthorized worker interrupt attempt - wrong workspace', {
            userId: socket.userId,
            workerWorkspace: workerProcess.workspaceId,
            userWorkspace: socket.workspaceId
          });
          emitWorkerError(mediaAccountId, 'Worker does not belong to your workspace', 'WORKSPACE_MISMATCH');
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
        emitWorkerError(socket.workspaceId, `Failed to interrupt worker sleep: ${error.message}`, 'WORKER_INTERRUPT_ERROR');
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
          emitWorkerError(socket.workspaceId, 'Insufficient permissions', 'INSUFFICIENT_PERMISSIONS');
          return;
        }

        if (!mediaAccountId) {
          emitWorkerError(socket.workspaceId, 'mediaAccountId is required', 'MISSING_ACCOUNT_ID');
          return;
        }

        // Find worker by mediaAccountID to get providerId
        let providerId = null;
        for (const [id, process] of manager.processes.entries()) {
          if (String(process.mediaAccountID) === String(mediaAccountId)) {
            providerId = id;
            if (process.workspaceId !== socket.workspaceId) {
              socketLogger.warn('Unauthorized notifications access - wrong workspace', {
                userId: socket.userId,
                workerWorkspace: process.workspaceId,
                userWorkspace: socket.workspaceId
              });
              emitWorkerError(mediaAccountId, 'Worker does not belong to your workspace', 'WORKSPACE_MISMATCH');
              return;
            }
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
        emitWorkerError(socket.workspaceId, `Failed to get notifications: ${error.message}`, 'NOTIFICATIONS_ERROR');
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
          emitWorkerError(socket.workspaceId, 'Insufficient permissions', 'INSUFFICIENT_PERMISSIONS');
          return;
        }

        if (!mediaAccountId) {
          emitWorkerError(socket.workspaceId, 'mediaAccountId is required', 'MISSING_ACCOUNT_ID');
          return;
        }

        // Verify account belongs to user's workspace
        const { readRecord } = require('../utilities/database/postgres/queries/CorePgCRUD');
        const accountResult = await readRecord('MediaAccount', { id: mediaAccountId }, socketLogger);
        
        if (!accountResult || !accountResult.data || accountResult.data.length === 0) {
          emitWorkerError(mediaAccountId, 'Media account not found', 'ACCOUNT_NOT_FOUND');
          return;
        }

        const account = Array.isArray(accountResult.data) ? accountResult.data[0] : accountResult.data;

        if (account.workspaceId !== socket.workspaceId) {
          socketLogger.warn('Unauthorized incidents access - wrong workspace', {
            userId: socket.userId,
            accountWorkspace: account.workspaceId,
            userWorkspace: socket.workspaceId
          });
          emitWorkerError(mediaAccountId, 'Account does not belong to your workspace', 'WORKSPACE_MISMATCH');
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
        emitWorkerError(socket.workspaceId, `Failed to get incidents: ${error.message}`, 'INCIDENTS_ERROR');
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
