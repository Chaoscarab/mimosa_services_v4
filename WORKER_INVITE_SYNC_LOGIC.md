# Worker Startup & Invite Sync Logic Flow

## Overview
This document graphs the logic flow of worker initialization, scheduled task retrieval, and invite synchronization.

---

## Phase 1: Worker Startup

```
┌─────────────────────────────────────────────────────────────────────┐
│ WorkerManager sends 'start' message to Worker Thread                 │
└─────────────────────────────────────────────────────────────────────┘
                               ↓
┌─────────────────────────────────────────────────────────────────────┐
│ ClientWorker.start(id, mediaAccountID, testObj)                      │
│ - Initialize logger                                                  │
│ - Set mediaAccountId                                                 │
│ - Create SQLite WAL connection (worker_shared.db)                    │
│ - Bind API methods (apiCleanup, apiSync)                             │
│ - Bind scheduler methods                                             │
└─────────────────────────────────────────────────────────────────────┘
                               ↓
┌─────────────────────────────────────────────────────────────────────┐
│ Send "workerReady" message back to WorkerManager                      │
└─────────────────────────────────────────────────────────────────────┘
                               ↓
┌─────────────────────────────────────────────────────────────────────┐
│ Call initializeEventDrivenSystem()                                   │
└─────────────────────────────────────────────────────────────────────┘
                               ↓
                    ┌──────────┴──────────┐
                    ↓                     ↓
        ┌───────────────────────┐  ┌────────────────────────┐
        │ Test Worker? (Day 2+) │  │ Sync API Limits/Usage  │
        │ YES: Sync yesterday   │  │ via performInitialSync()│
        │ data to Postgres      │  └────────────────────────┘
        └───────────────────────┘
                    ↓
         ┌──────────────────────────┐
         │ getScheduledTasks()      │
         │ (See Phase 2 below)      │
         └──────────────────────────┘
                    ↓
         ┌──────────────────────────┐
         │ triggerTaskProcessing()  │
         └──────────────────────────┘
                    ↓
    ┌───────────────────────────────────┐
    │ Event Loop:                        │
    │ while (running && !isShuttingDown) │
    │   - Wait for tasks                 │
    │   - Listen for parentPort messages │
    └───────────────────────────────────┘
```

---

## Phase 2: Get Scheduled Tasks

```
┌─────────────────────────────────────────────────────────────────────┐
│ getScheduledTasks()                                                  │
│ Called at worker initialization & after each task completes          │
└─────────────────────────────────────────────────────────────────────┘
                               ↓
                    ┌──────────┴──────────┐
                    ↓                     ↓
      ┌────────────────────────┐  ┌──────────────────────────┐
      │ Get API Limits from    │  │ Query Active Invite      │
      │ SQLite                 │  │ Sequences (not exhausted)│
      └────────────────────────┘  └──────────────────────────┘
                    ↓                     ↓
                    └──────────┬──────────┘
                               ↓
                    ┌──────────────────────────┐
                    │ Query Posts for Today    │
                    │ (or test date override)  │
                    └──────────────────────────┘
                               ↓
            ┌──────────────────┴──────────────────┐
            ↓                                      ↓
  ┌──────────────────────────┐        ┌───────────────────────┐
  │ Active Invite Forms      │        │ No Active Invites     │
  │ & Posts Scheduled?       │        │ But Posts Scheduled?  │
  └──────────────────────────┘        └───────────────────────┘
            ↓                                      ↓
      ┌─────────────┐                     ┌──────────────────┐
      │ YES         │                     │ YES              │
      └─────────────┘                     └──────────────────┘
            ↓                                      ↓
      Schedule both                       Schedule posts only
      connection requests                 (algorithmScheduler)
      & posts
            ↓                                      ↓
            └──────────────┬───────────────────────┘
                           ↓
            ┌──────────────────────────────────┐
            │ Check MediaAccount sync status:  │
            │ - invitesSentSynced              │
            │ - invitesReceivedSynced          │
            └──────────────────────────────────┘
                           ↓
        ┌──────────────────┴──────────────────┐
        ↓                                      ↓
   Both NOT synced?                     Both already synced?
        ↓                                      ↓
   Add to taskSchedule[0]:              Add to taskSchedule[0]:
   {type: "invite_sync",                {type: "invite_sync_recent",
    calls: 1}                           calls: 1}
        ↓                                      ↓
        └──────────────────┬──────────────────┘
                           ↓
            ┌──────────────────────────┐
            │ Return taskSchedule      │
            │ Array of task batches    │
            └──────────────────────────┘
```

---

## Phase 3A: General Invite Sync (`invite_sync`)

**Triggered:** First time syncing all invites OR resetting from previous incomplete sync

```
┌─────────────────────────────────────────────────────────────────────┐
│ executeTask({type: "invite_sync"})                                   │
│ Handler calls: this.inviteSync()                                     │
└─────────────────────────────────────────────────────────────────────┘
                               ↓
            ┌──────────────────────────────┐
            │ Get MediaAccount record      │
            │ (validate exists & extract)  │
            └──────────────────────────────┘
                               ↓
        ┌──────────────────────┴──────────────────────┐
        ↓                                              ↓
    ═════════════════════════════════════════════════════════════════
    SENT INVITES LOOP                   RECEIVED INVITES LOOP
    ═════════════════════════════════════════════════════════════════
        ↓                                              ↓
    invitesSentSynced?                          invitesReceivedSynced?
        ↓                                              ↓
    NO → Set sentLooping = true              NO → Set receivedLooping = true
        ↓                                              ↓
    while(sentLooping) {                    while(receivedLooping) {
        ↓                                              ↓
    Get API limit check:                    Get API limit check:
    'LINKEDIN_GET_SENT_INVITES'             'LINKEDIN_GET_RECEIVED_INVITES'
        ↓                                              ↓
    Remaining quota available?              Remaining quota available?
        ↓                                              ↓
    NO ──→ Save cursor progress ────────────→ Break loop (API limit reached)
    YES ↓                                              ↓
        ↓                                              ↓
    Create timeout promise with              Create timeout promise with
    delay_min/delay_max                      delay_min/delay_max
        ↓                                              ↓
    Await timeout:                           Await timeout:
    - Continues normally                     - Continues normally
    - Returns 'interrupted' if paused        - Returns 'interrupted' if paused
        ↓                                              ↓
    If interrupted:                         If interrupted:
    → Save cursor                           → Save cursor
    → Return {success: false}                → Return {success: false}
        ↓                                              ↓
    Call API:                               Call API:
    getSentInvites(id, cursor)              getReceivedInvites(id, cursor)
        ↓                                              ↓
    Increment call counts:                  Increment call counts:
    - calls_made_day + 1                    - calls_made_day + 1
    - calls_made_week + 1                   - calls_made_week + 1
        ↓                                              ↓
    Update SQLite API limits                Update SQLite API limits
        ↓                                              ↓
    Response valid?                         Response valid?
    NO ──→ Log error, continue              NO ──→ Log error, continue
    YES ↓                                              ↓
        ↓                                              ↓
    Extract cursor                          Extract cursor
    from response                           from response
        ↓                                              ↓
    Process API items array:                Process API items array:
    Transform to invitations:               Transform to invitations:
    {inviteId, invitedUserId,              {inviteId, invitedUserId,
     mediaAccountId}                        mediaAccountId}
        ↓                                              ↓
    Batch create in Postgres:               Batch create in Postgres:
    (batchCreateInvitations handles         (batchCreateInvitations handles
     duplicates via ON CONFLICT)             duplicates via ON CONFLICT)
        ↓                                              ↓
    Log success/error                       Log success/error
        ↓                                              ↓
    Has cursor for next page?               Has cursor for next page?
    NO ──→ Set invitesSentSynced = true     NO ──→ Set invitesReceivedSynced = true
           sentLooping = false                     receivedLooping = false
    YES ↓  (loop continues)                 YES ↓  (loop continues)
        ↓                                              ↓
    } ← End while loop                      } ← End while loop
        ↓                                              ↓
    ═════════════════════════════════════════════════════════════════
        ↓
    Return { success: true, 
             message: 'Invite sync completed' }
```

---

## Phase 3B: Recent Invite Sync (`invite_sync_recent`)

**Triggered:** When syncs already complete, pulls only recent changes (last 10 invites)

```
┌─────────────────────────────────────────────────────────────────────┐
│ executeTask({type: "invite_sync_recent"})                            │
│ Handler calls: this.recentInviteSync()                               │
└─────────────────────────────────────────────────────────────────────┘
                               ↓
            ┌──────────────────────────────┐
            │ Get MediaAccount record      │
            │ (validate exists & extract)  │
            └──────────────────────────────┘
                               ↓
            ┌──────────────────────────────┐
            │ Get last 10 saved invites    │
            │ from Postgres (ordered DESC) │
            └──────────────────────────────┘
                               ↓
        ┌──────────────────────┴──────────────────────┐
        ↓                                              ↓
    ═════════════════════════════════════════════════════════════════
    RECENT SENT INVITES LOOP                RECENT RECEIVED INVITES
    ═════════════════════════════════════════════════════════════════
        ↓                                              ↓
    invitesSentSynced !== true?             invitesReceivedSynced !== true?
        ↓                                              ↓
    YES → Set sentLooping = true            YES → Set receivedLooping = true
    NO → Skip loop                          NO → Skip loop
        ↓                                              ↓
    Get sent cursor from DB:                Get received cursor from DB:
    type: 'start_sent_invites'              type: 'start_received_invites'
        ↓                                              ↓
    while(sentLooping) {                    while(receivedLooping) {
        ↓                                              ↓
    Check API quota:                        Check API quota:
    'LINKEDIN_GET_SENT_INVITES'             'LINKEDIN_GET_RECEIVED_INVITES'
        ↓                                              ↓
    Remaining available?                    Remaining available?
        ↓                                              ↓
    NO ──→ Save cursor & break              NO ──→ Save cursor & break
    YES ↓                                              ↓
        ↓                                              ↓
    Create & await timeout promise          Create & await timeout promise
        ↓                                              ↓
    API Call:                               API Call:
    getSentInvites(id, cursor)              getRecievedInvites(id, cursor)
        ↓                                              ↓
    Increment counters & update DB          Increment counters & update DB
        ↓                                              ↓
    Check if response items already         Check if response items already
    in lastTenInvites (compare IDs)         in lastTenInvites (compare IDs)
        ↓                                              ↓
    Found existing invite?                  Found existing invite?
    YES ──→ sentLooping = false             YES ──→ receivedLooping = false
            Update flag: invitesSentSynced           Update flag: invitesReceivedSynced
    NO ↓                                              ↓
        ↓                                              ↓
    Create invitations from API items       Create invitations from API items
        ↓                                              ↓
    Has next cursor?                        Has next cursor?
    NO ──→ sentLooping = false              NO ──→ receivedLooping = false
           Update flag                             Update flag
    YES ↓  (loop continues)                 YES ↓  (loop continues)
        ↓                                              ↓
    } ← End while loop                      } ← End while loop
        ↓                                              ↓
    ═════════════════════════════════════════════════════════════════
        ↓
    Return { success: true, 
             message: 'Invite sync completed' }
```

---

## Key Differences: `invite_sync` vs `invite_sync_recent`

| Aspect | `invite_sync` | `invite_sync_recent` |
|--------|---------------|----------------------|
| **Trigger** | Invites not yet synced | Invites already synced |
| **Scope** | All invites (from beginning) | Last 10 invites only |
| **Cursor Type** | `'sent_invites'`, `'received_invites'` | `'start_sent_invites'`, `'start_received_invites'` |
| **Exit Condition** | No more cursor (reached end) | Found duplicate in last 10 |
| **Flag Set** | When no more cursor | After finding duplicate |
| **Use Case** | Initial full sync | Periodic updates/recent changes |

---

## Task Processing Flow

```
┌────────────────────────────────────┐
│ triggerTaskProcessing()            │
│ (called when task available)       │
└────────────────────────────────────┘
              ↓
┌────────────────────────────────────┐
│ setImmediate(() =>                 │
│   processAvailableTasks())         │
└────────────────────────────────────┘
              ↓
┌────────────────────────────────────────────────┐
│ processAvailableTasks()                        │
│ - Lock processingQueue flag                    │
│ - Check impromptu tasks (high priority)        │
│ - Then check scheduled tasks (lower priority)  │
└────────────────────────────────────────────────┘
              ↓
┌────────────────────────────────────────────────┐
│ For each task in queue:                        │
│ executeTask(task)                              │
│   - Match task.type                            │
│   - Call appropriate handler                   │
│   - Track active operations                    │
│   - Handle errors                              │
└────────────────────────────────────────────────┘
              ↓
┌────────────────────────────────────────────────┐
│ Task handlers include:                         │
│ - invite_sync → inviteSync()                   │
│ - invite_sync_recent → recentInviteSync()      │
│ - LINKEDIN_CREATE_POST → createLNPost()        │
│ - LINKEDIN_INVITE_CLASSIC → sendLNInvites()    │
│ - sleep/wakeup → sleep/wakeup operations       │
│ - startDayCleanup/startWeekCleanup             │
└────────────────────────────────────────────────┘
```

---

## Known Issues

### Code Bug in recentInviteSync.js

**Location:** Line 161 (sent invites completion)

**Issue:** Uses wrong variable name when updating MediaAccount flag

```javascript
// WRONG:
await updateRecord("MediaAccount", this.account_id, { invitesSentSynced: true }, this.logger);

// CORRECT:
await updateRecord("MediaAccount", this.mediaAccountId, { invitesSentSynced: true }, this.logger);
```

**Impact:** The `invitesSentSynced` flag may not be properly saved after the first sync completes, potentially causing repeated full syncs on subsequent worker runs instead of using the faster recent invite sync.

**Comparison:** `inviteSync.js` correctly uses `this.mediaAccountId` for the same operation.

---

## Error Handling & Recovery

### Invite Sync Interruption Points

```
API Quota Exhausted
    ↓
Save current cursor to DB
    ↓
Break loop (resume on next run)
    ↓
Mark task incomplete

────────────────────────────────

Timeout Interrupted (Worker paused)
    ↓
Save current cursor to DB
    ↓
Return {success: false, message: 'Interrupted'}
    ↓
Mark task incomplete

────────────────────────────────

Invalid API Response
    ↓
Log error
    ↓
Continue to next iteration
    ↓
API call quota STILL incremented

────────────────────────────────

Database Error (batch create)
    ↓
Log error
    ↓
Throw error (bubbles to executeTask)
    ↓
Worker pauses
    ↓
Remains paused until manually resumed
```

---

## State Management

### MediaAccount Flags
```
invitesSentSynced: boolean
  - false: Full sync needed via invite_sync
  - true: Only pull recent via invite_sync_recent

invitesReceivedSynced: boolean
  - false: Full sync needed via invite_sync
  - true: Only pull recent via invite_sync_recent
```

### Cursor Records
```
Type: 'sent_invites' (general sync)
Type: 'received_invites' (general sync)
Type: 'start_sent_invites' (recent sync)
Type: 'start_received_invites' (recent sync)

Cursor: pagination token from API
mediaAccountId: account being synced
```

