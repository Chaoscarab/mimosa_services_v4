# WebSocket Contract — Mimosa Frontend

This document describes every Socket.IO event the frontend emits and listens for.
Use it as the authoritative spec when building the backend worker server.

---

## Connection

| Concern | Detail |
|---|---|
| Server URL | `process.env.NEXT_PUBLIC_WORKER_URL` (default `http://localhost:4000`) |
| Transport | `websocket` (fallback `polling` only in account-deletion helper) |
| Auth | Bearer JWT in `socket.auth.token` from `POST /api/auth/socket-token` |
| Reconnection | Up to 10 attempts, 2 s delay |

The SocketProvider opens one shared connection per authenticated session and distributes it via React context.

---

## Events the Frontend Emits

### `worker:request`
Request current state for one tracked element (workspace or media account).

```jsonc
{
  "id": "<workspaceId | mediaAccountId>"
}
```

### `worker:requestAll`
Batch request state for all media accounts currently rendered.

```jsonc
{
  "ids": ["<mediaAccountId>", "<mediaAccountId>"]
}
```

### `start_worker`
```jsonc
{ "mediaAccountId": "<mediaAccountId>" }
```

### `pause_worker`
```jsonc
{ "mediaAccountId": "<mediaAccountId>" }
```

### `resume_worker`
```jsonc
{ "mediaAccountId": "<mediaAccountId>" }
```

### `stop_worker`
```jsonc
{ "mediaAccountId": "<mediaAccountId>" }
```

### `action:submit`
Submit an action for a specific media account.

```jsonc
{
  "mediaAccount": "<mediaAccountId>",
  "type": "<action type>",
  "data": { ... }
}
```

Supported action `type` values:
- `invite_test` → `{ uuid, workspaceId, userId }`
- `connection_request` → `{ uuid, workspaceId, userId }`
- `sn_people_search` → `{ uuid, workspaceId, userId, searchParams }`
- `search_linkedin_id` → `{ uuid, workspaceId, userId, parameterType, keyword, limit }`

---

## Events the Frontend Listens For

### `worker:event`
Single inbound channel for all worker/workspace updates.

```jsonc
{
  "mediaAccount": "<workspaceId | mediaAccountId>",
  "type": "<event type string>",
  "data": { ... },
  "workspaceId": "<workspaceId>",
  "timestamp": "2026-03-03T00:00:00.000Z",

  // compatibility alias
  "id": "<workspaceId | mediaAccountId>"
}
```

Handled `type` values:
- `status`
- `worker_started`
- `worker_stopped`
- `worker_paused`
- `worker_resumed`
- `notification`
- `error`
- `account_connected`
- `workspace_updated`
- `sn_people_search_response`
- `search_linkedin_id_response`
- `invite_test_response`
- `connection_request_response`

Routing rules:
- `payload.mediaAccount === mediaAccountId` → account-level listeners
- `payload.workspaceId === workspaceId && payload.type in ('account_connected', 'workspace_updated')` → workspace refresh
- `search_linkedin_id_response` additionally matches `payload.data.uuid`

---

## Known Worker Status Values

- `running`
- `idle`
- `paused`
- `process shutdown`
- `shutting_down`
