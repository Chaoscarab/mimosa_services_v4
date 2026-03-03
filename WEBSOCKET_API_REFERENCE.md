# WebSocket API Reference

## Overview
This document describes all WebSocket events for the Mimosa Services application. Events are organized into Client → Server (requests) and Server → Client (responses/notifications).

> Contract update (2026-03-03): frontend worker-scoped traffic now uses `action:submit` with payload
> `{ mediaAccount, type, data }`, and `worker:event` now includes `mediaAccount` as the canonical routing key
> (with `id` retained as a compatibility alias).

---

## Authentication

All socket connections require JWT authentication via one of:
- `socket.handshake.auth.token`
- `socket.handshake.query.token`
- `socket.handshake.headers.authorization` (Bearer token)

### Required Permissions
- `process_status` - View worker status, notifications, and incidents
- `worker_control` - Start, stop, pause, and resume workers

---

## Connection Events

### Server → Client: `connectionEstablished`
Sent immediately after successful authentication.

```typescript
{
  socketId: string;          // Socket connection ID
  userId: string;            // Authenticated user ID
  workspaceId: string;       // User's workspace ID
  serverTime: string;        // ISO timestamp
  permissions: string[];     // User's permissions array
}
```

### Server → Client: `ping`
Heartbeat sent every 25 seconds.

```typescript
{
  timestamp: number;         // Unix timestamp in milliseconds
}
```

### Client → Server: `pong`
Response to heartbeat ping.

```typescript
{
  timestamp: number;         // Original timestamp from ping
}
```

---

## Workspace & Account Management

### Client → Server: `workspaceData`
Request worker status for all accounts in user's workspace.

**Payload:** None

**Required Permission:** `process_status`

**Response:** `workspaceData` event

### Server → Client: `workspaceData`
Returns status of all workers in the workspace.

```typescript
{
  accounts: Array<{
    id: string;              // Provider ID (account ID)
    status: string;          // Worker status ('idle', 'running', 'paused', etc.)
    lastUpdate: string;      // ISO timestamp
    processCount: number;    // Number of processes
  }>;
  timestamp: string;         // ISO timestamp
  workspaceId: string;       // Workspace ID
}
```

### Client → Server: `accountData`
Same as `workspaceData` - request account status.

**Payload:**
```typescript
{
  // Currently accepts any data, processes same as workspaceData
}
```

**Required Permission:** `process_status`

**Response:** `workspaceData` event

---

## Worker Control

### Client → Server: `start_worker`
Create and start a worker for a media account.

**Payload:**
```typescript
{
  mediaAccountId: string;    // Media account CUID
}
```

**Required Permission:** `worker_control`

**Responses:**
- `worker_started` - Worker created successfully
- `worker_already_exists` - Worker already running
- `error` - Failed to start worker

### Server → Client: `worker_started`
Worker successfully started.

```typescript
{
  providerId: string;        // Account provider ID
  mediaAccountId: string;    // Media account CUID
  status: string;            // Worker status (usually 'starting' or 'idle')
}
```

### Server → Client: `worker_already_exists`
Worker already running for this account.

```typescript
{
  providerId: string;        // Account provider ID
  status: string;            // Current worker status
  message: string;           // 'Worker already running'
}
```

### Client → Server: `stop_worker`
Gracefully shutdown a worker.

**Payload:**
```typescript
{
  providerId: string;        // Account provider ID
}
```

**Required Permission:** `worker_control`

**Response:** `worker_stopped` event

### Server → Client: `worker_stopped`
Worker shutdown initiated.

```typescript
{
  providerId: string;        // Account provider ID
  status: string;            // 'shutting_down'
  message: string;           // Status message
}
```

### Client → Server: `pause_worker`
Pause a running worker.

**Payload:**
```typescript
{
  providerId: string;        // Account provider ID
  message?: string;          // Optional reason for pause
}
```

**Required Permission:** `worker_control`

**Response:** `worker_paused` event

### Server → Client: `worker_paused`
Worker paused successfully.

```typescript
{
  providerId: string;        // Account provider ID
  message: string;           // Pause message
}
```

### Client → Server: `resume_worker`
Resume a paused worker.

**Payload:**
```typescript
{
  providerId: string;        // Account provider ID
}
```

**Required Permission:** `worker_control`

**Response:** `worker_resumed` event

### Server → Client: `worker_resumed`
Worker resumed successfully.

```typescript
{
  providerId: string;        // Account provider ID
  message: string;           // 'Worker resumed'
}
```

### Client → Server: `interrupt_worker_sleep`
Interrupt a worker's current sleep or wakeup task.

**Payload:**
```typescript
{
  mediaAccountId: string;    // Media account ID
}
```

**Required Permission:** `worker_control`

**Response:** `worker_sleep_interrupted` event

**Description:** Forcefully ends any active `long_sleep`, `short_sleep`, or `wakeUp` task. The interrupted task is not rescheduled - the worker immediately proceeds to the next task in its queue. Use this when you need the worker to wake up immediately and continue processing.

### Server → Client: `worker_sleep_interrupted`
Worker sleep/wakeup interrupted successfully.

```typescript
{
  mediaAccountId: string;    // Media account ID
  providerId: string;        // Account provider ID
  message: string;           // 'Worker sleep interrupted successfully'
}
```

---

## Worker Status Broadcasts

These events are broadcast to all clients in a workspace when worker state changes.

### Server → Client: `status`
Broadcast when worker state changes.

**Room:** `workspace_{workspaceId}`

```typescript
{
  id: string;                // Media account ID
  status: string;            // New status ('idle', 'running', 'paused', 'process shutdown')
}
```

### Server → Client: `notification`
Broadcast when worker sends a notification.

**Room:** `workspace_{workspaceId}`

```typescript
{
  id: string;                // Media account ID
  notification: string;      // Notification message
}
```

---

## Data Retrieval

### Client → Server: `get_notifications`
Retrieve all notifications for a worker.

**Payload:**
```typescript
{
  providerId: string;        // Account provider ID
}
```

**Required Permission:** `process_status`

**Response:** `notifications` event

### Server → Client: `notifications`
Returns notification history.

```typescript
{
  providerId: string;        // Account provider ID
  notifications: Array<{
    id: string;              // Notification CUID
    workerId: string;        // Worker/provider ID
    type: string;            // 'Log' or 'Error'
    message: string;         // Notification message
    createdAt: string;       // ISO timestamp
    updatedAt: string;       // ISO timestamp
  }>;
}
```

### Client → Server: `get_incidents`
Retrieve incidents for a media account.

**Payload:**
```typescript
{
  mediaAccountId: string;    // Media account CUID
  type?: string;             // Optional: filter by type ('paused', 'error', etc.)
}
```

**Required Permission:** `process_status`

**Response:** `incidents` event

### Server → Client: `incidents`
Returns incident history.

```typescript
{
  mediaAccountId: string;    // Media account CUID
  incidents: Array<{
    id: string;              // Incident CUID
    mediaAccountId: string;  // Media account CUID
    type: string;            // Incident type
    details: string;         // Incident details/message
    createdAt: string;       // ISO timestamp
    updatedAt: string;       // ISO timestamp
  }>;
}
```

---

## Task Management

### Client → Server: `search_linkedin_id`
Search for LinkedIn profiles/companies.

**Payload:**
```typescript
{
  uuid: string;              // Unique request identifier
  workspaceId: string;       // Workspace ID
  userId: string;            // User ID
  mediaAccountId: string;    // Media account to use for search
  parameterType: string;     // 'people' or 'company'
  keyword: string;           // Search keyword
  limit?: number;            // Results limit (default: 20)
}
```

**Response:** `search_linkedin_id_response` event

### Server → Client: `search_linkedin_id_response`
Returns search results or error.

**Room:** `user_{userId}`

```typescript
// Success
{
  uuid: string;              // Original request UUID
  status: 'results';
  items: Array<{
    // LinkedIn profile/company data
    id: string;
    name: string;
    // ... other LinkedIn fields
  }>;
}

// Error
{
  uuid: string;              // Original request UUID
  status: 'error';
  message: string;           // Error message
}
```

### Client → Server: `test_invite`
Test invite functionality.

**Payload:**
```typescript
{
  uuid: string;              // Unique request identifier
  workspaceId: string;       // Workspace ID
  userId: string;            // User ID
  mediaAccountId: string;    // Media account to test
  testMessage?: string;      // Optional test message
}
```

**Response:** `test_invite_response` event

### Server → Client: `test_invite_response`
Returns test results.

**Room:** `user_{userId}`

```typescript
{
  uuid: string;              // Original request UUID
  status: 'results';
  data: any;                 // Test result data
}
```

---

## Testing & Utilities

### Client → Server: `testing`
Test socket connection.

**Payload:**
```typescript
any                          // Any test data
```

**Response:** `testing` event

**Note:** Rate limited to 10 requests per minute.

### Server → Client: `testing`
Echo test response.

```typescript
{
  message: 'Production test successful';
  timestamp: string;         // ISO timestamp
  socketId: string;          // Socket connection ID
  data: any;                 // Echoed request data
}
```

---

## Error Handling

### Server → Client: `error`
Generic error response.

```typescript
{
  message: string;           // Error description
  code: string;              // Error code
  details?: string;          // Additional error details
}
```

### Common Error Codes
- `INSUFFICIENT_PERMISSIONS` - User lacks required permission
- `NO_TOKEN` - Authentication token not provided
- `TOKEN_EXPIRED` - JWT token expired
- `INVALID_TOKEN` - Invalid JWT token
- `WORKSPACE_MISMATCH` - Resource belongs to different workspace
- `WORKER_NOT_FOUND` - Worker does not exist
- `ACCOUNT_NOT_FOUND` - Media account not found
- `MISSING_ACCOUNT_ID` - Required mediaAccountId not provided
- `MISSING_PROVIDER_ID` - Required providerId not provided
- `WORKSPACE_DATA_ERROR` - Failed to retrieve workspace data
- `WORKER_START_ERROR` - Failed to start worker
- `WORKER_STOP_ERROR` - Failed to stop worker
- `WORKER_PAUSE_ERROR` - Failed to pause worker
- `WORKER_RESUME_ERROR` - Failed to resume worker
- `NOTIFICATIONS_ERROR` - Failed to retrieve notifications
- `INCIDENTS_ERROR` - Failed to retrieve incidents
- `RATE_LIMIT` - Too many requests

---

## Shutdown Events

### Server → Client: `serverShutdown`
Broadcast to all clients when server is shutting down.

```typescript
{
  message: 'Server is shutting down';
  timestamp: string;         // ISO timestamp
}
```

---

## Socket Rooms

Clients are automatically joined to rooms based on their authentication:

- `workspace_{workspaceId}` - All users in the workspace
- `user_{userId}` - Specific user (for targeted messages)

Events can be:
- **Broadcast** to workspace room (all users see it)
- **Targeted** to user room (only that user sees it)
- **Unicast** to specific socket (only that connection sees it)

---

## Frontend Implementation Example

```typescript
import { io, Socket } from 'socket.io-client';

interface WorkerStatus {
  id: string;
  status: string;
  lastUpdate: string;
  processCount: number;
}

class MimosaSocketClient {
  private socket: Socket;

  constructor(token: string) {
    this.socket = io('https://services.mimosamessenger.com', {
      auth: { token },
      transports: ['websocket', 'polling']
    });

    this.setupListeners();
  }

  private setupListeners() {
    // Connection
    this.socket.on('connectionEstablished', (data) => {
      console.log('Connected:', data.userId);
    });

    // Heartbeat
    this.socket.on('ping', (data) => {
      this.socket.emit('pong', data);
    });

    // Worker status
    this.socket.on('workspaceData', (data) => {
      console.log('Workspace workers:', data.accounts);
    });

    this.socket.on('status', (data) => {
      console.log('Worker status changed:', data);
    });

    this.socket.on('worker_sleep_interrupted', (data) => {
      console.log('Worker sleep interrupted:', data);
    });

    // Notifications
    this.socket.on('notifications', (data) => {
      console.log('Notifications:', data.notifications);
    });

    // Errors
    this.socket.on('error', (error) => {
      console.error('Socket error:', error);
    });
  }

  // Worker control
  startWorker(mediaAccountId: string) {
    this.socket.emit('start_worker', { mediaAccountId });
  }

  stopWorker(providerId: string) {
    this.socket.emit('stop_worker', { providerId });
  }

  pauseWorker(providerId: string, message?: string) {
    this.socket.emit('pause_worker', { providerId, message });
  }

  resumeWorker(providerId: string) {
    this.socket.emit('resume_worker', { providerId });
  }

  interruptWorkerSleep(mediaAccountId: string) {
    this.socket.emit('interrupt_worker_sleep', { mediaAccountId });
  }

  // Data retrieval
  getNotifications(providerId: string) {
    this.socket.emit('get_notifications', { providerId });
  }

  getIncidents(mediaAccountId: string, type?: string) {
    this.socket.emit('get_incidents', { mediaAccountId, type });
  }

  getWorkspaceData() {
    this.socket.emit('workspaceData');
  }

  // Task submission
  searchLinkedIn(params: {
    uuid: string;
    workspaceId: string;
    userId: string;
    mediaAccountId: string;
    parameterType: string;
    keyword: string;
    limit?: number;
  }) {
    this.socket.emit('search_linkedin_id', params);
  }
}

export default MimosaSocketClient;
```

---

## Connection Limits & Security

- **Max connections per IP:** 50
- **Connection throttle:** 100ms between connections
- **Socket timeout:** 30 seconds
- **Heartbeat interval:** 25 seconds
- **Heartbeat timeout:** 60 seconds
- **Max buffer size:** 1MB
- **CORS:** Configured via environment

---

## Notes

1. All timestamps are in ISO 8601 format
2. All IDs use CUID format unless specified
3. Worker identification uses `providerId` (string) which is the account's provider ID
4. Media account identification uses `mediaAccountId` (CUID)
5. Workspace broadcasts use room pattern: `workspace_{workspaceId}`
6. User-targeted messages use room pattern: `user_{userId}`
7. Permission checks happen on every secured event
8. Workspace verification ensures users can only access their own workspace resources
