# Global Test Worker Lifecycle Fixes

## Summary of Changes

### 1. **Excluded Test Workers from Standard Startup** ✅
**File:** `worker_classes/workerManager.js:348`

**Problem:** Test workers with `providerId` like 'test-provider-1234567890' were being loaded on every server restart alongside real workers.

**Fix:** Modified `startWorkers()` SQL query to exclude test workers:
```sql
SELECT * FROM "MediaAccount" 
WHERE "subscriptionStatus" = 'active' 
AND "providerId" NOT LIKE 'test-provider-%'
```

**Impact:**
- Test workers no longer auto-start on server restart
- Only legitimate client workers initialize
- Test workers only created via `/globalTest` endpoint

---

### 2. **Created Orphaned Test Worker Cleanup Function** ✅
**File:** `worker_classes/workerManager.js:405-502`

**Function:** `cleanupOrphanedTestWorkers()`

**What it does:**
1. Queries all MediaAccounts with `providerId LIKE 'test-provider-%'`
2. Checks each against `manager.tasks` Map (active test tasks)
3. Checks each against `manager.processes` Map (running workers)
4. Identifies orphaned workers (no task, no process)
5. Calls `unseedFullTestData()` for each orphaned worker
6. Logs cleanup results

**Returns:**
```javascript
{
  cleaned: number,      // Successfully cleaned
  failed: number,       // Failed to clean
  active: number,       // Active test workers (kept)
  details: [           // Array of cleanup operations
    {
      mediaAccountId: string,
      providerId: string,
      status: 'cleaned' | 'failed',
      error?: string
    }
  ]
}
```

---

### 3. **Integrated Cleanup into Server Startup** ✅
**File:** `index.js:964-984`

**When:** Called during `initializeWorkerProcesses()` before starting workers

**Behavior:**
- Runs automatically on server startup
- Logs cleanup results to console and winston
- Continues with worker startup even if cleanup fails
- Non-blocking (errors logged but don't prevent startup)

**Console Output:**
```
[2025-12-01T23:55:06.671Z] 🧹 Cleaning up orphaned test workers...
[2025-12-01T23:55:06.809Z] ✅ Test worker cleanup complete: { cleaned: 2, failed: 0, active: 1 }
```

---

### 4. **Added Manual Cleanup Endpoint** ✅
**File:** `routes/globalTest.js:398-433`

**Endpoint:** `POST /globalTest/cleanup-orphaned-workers`

**Authentication:** Requires `x-admin-key` header

**Response:**
```json
{
  "success": true,
  "message": "Orphaned test worker cleanup complete",
  "data": {
    "cleaned": 2,
    "failed": 0,
    "active": 1,
    "details": [...]
  }
}
```

**Use case:** Manual cleanup during development or if automatic cleanup fails

---

### 5. **Fixed Worker Logger Initialization** ✅
**File:** `worker_classes/worker.js:77-94`

**Problem:** `new AppLogger()` could throw if directory creation failed, leaving `this.logger` as `null`

**Fix:** Wrapped logger creation in try-catch with fallback:
```javascript
try {
    this.logger = new AppLogger({
        ...config.winston, 
        logDir: `${config.winston.logDir}/worker-${this.id}`
    });
} catch (loggerError) {
    // Fallback to basic logger
    this.logger = new AppLogger({
        ...config.winston, 
        logDir: './logs'
    });
    this.logger.error('Failed to create worker-specific logger, using fallback');
}
```

**Impact:**
- Worker always has functioning logger
- Test workers created late in lifecycle won't crash
- Graceful degradation if directory creation fails

---

### 6. **Fixed Winston Directory Creation** ✅
**File:** `utilities/winston/winston.js:35-53, 607`

**Changes:**
1. `ensureLogDirectory()` now returns the actual directory used
2. Constructor uses returned directory: `this.logDir = ensureLogDirectory(this.logDir)`
3. Fallback hierarchy: requested dir → ./logs → . (current dir)

**Impact:**
- Winston always has valid directory for transports
- No more "Attempt to write logs with no transports" warnings
- Test workers can create log directories after server startup

---

### 7. **Fixed Winston Metadata Handling** ✅
**File:** `utilities/winston/winston.js:966-978`

**Problem:** Non-object metadata (strings, numbers) spread into character indexes

**Fix:** Check metadata type before spreading:
```javascript
const metaObj = (meta && typeof meta === 'object' && !Array.isArray(meta)) 
    ? meta 
    : { data: meta };
```

**Impact:**
- `logger.debug('message', stringValue)` now works correctly
- No more `{"0":"d","1":"e",...}` in logs
- Cleaner log output

---

## Complete Worker Lifecycle Flow

### Standard Worker Initialization (Server Startup)
```
1. Server starts
2. initializeWorkerProcesses() called
3. manager.cleanupOrphanedTestWorkers() - removes orphaned test workers
4. manager.startWorkers()
   - Query: SELECT ... WHERE subscriptionStatus='active' AND providerId NOT LIKE 'test-provider-%'
   - Creates workers for real accounts only
5. Workers initialize with AppLogger (with fallback)
6. Workers enter task processing loop
```

### Global Test Worker Lifecycle
```
1. POST /globalTest
2. seedFullTestData() - creates test user, workspace, media account
3. manager.globalWorkerTest(days, account)
   - Creates task in manager.tasks Map
   - task = { id, worker, accountObj, simDateVar, daysToSimulate, dayCounter }
4. manager.createProcess(account, taskId)
   - Creates Worker thread
   - Sends 'start' message with testObj
5. worker.start(id, mediaAccountId, testObj)
   - Creates AppLogger with fallback
   - Sets up date override
   - Processes tasks for simulated day
6. worker.shutdown()
   - Completes active operations
   - Closes SQLite
   - Restores Date
   - Sends 'shutdownComplete' with testId
7. manager receives 'shutdownComplete'
   - If dayCounter < daysToSimulate:
     → Increment dayCounter
     → Advance simDateVar
     → createProcess(account, testId) - next day
   - Else:
     → unseedFullTestData()
     → tasks.delete(testId)
     → Test complete
```

### Server Restart with Active Test
```
1. Server restarts
2. Test MediaAccounts still in database
3. initializeWorkerProcesses()
4. manager.cleanupOrphanedTestWorkers()
   - Finds test accounts with providerId='test-provider-...'
   - Checks manager.tasks (empty - server just started)
   - Checks manager.processes (empty - no workers yet)
   - All test accounts are orphaned
   - Calls unseedFullTestData() for each
   - Deletes test data
5. manager.startWorkers()
   - Query excludes test workers
   - Only real workers start
```

---

## Testing Checklist

### Scenario 1: Normal Test Run
- [ ] POST /globalTest creates test worker
- [ ] Test worker processes tasks
- [ ] Each day completes and restarts worker
- [ ] Final day completes and cleans up automatically
- [ ] No orphaned workers remain

### Scenario 2: Server Restart During Test
- [ ] Start global test
- [ ] Restart server mid-test
- [ ] Orphaned test workers are cleaned up on startup
- [ ] Real workers start normally
- [ ] No test workers auto-start

### Scenario 3: Multiple Concurrent Tests (Should Fail)
- [ ] Start global test
- [ ] Try to start another global test
- [ ] Second test returns 409 "Test already running"

### Scenario 4: Manual Cleanup
- [ ] Create test data via POST /globalTest
- [ ] Kill server before test completes
- [ ] Restart server
- [ ] Verify orphaned workers cleaned automatically
- [ ] OR call POST /globalTest/cleanup-orphaned-workers manually

### Scenario 5: Logger Fallback
- [ ] Create test worker with invalid log directory
- [ ] Worker falls back to ./logs directory
- [ ] Worker continues functioning
- [ ] Logs contain fallback warning

---

## Monitoring & Logs

### Startup Logs to Watch For:
```
[timestamp] 🧹 Cleaning up orphaned test workers...
[timestamp] ✅ Test worker cleanup complete: { cleaned: X, failed: Y, active: Z }
[timestamp] ✅ Worker auto-start is ENABLED
[timestamp] Found X active accounts to initialize workers for (test workers excluded)
```

### Test Worker Logs:
```
Starting global worker test { testId, daysToSimulate, accountId, providerId }
Worker test-provider-1234567890 created
Test day X complete
Starting next test day: X/Y
Test run complete, cleaning up test data
```

### Warning Logs:
```
Failed to create worker-specific logger, using fallback
Test worker cleanup failed (continuing with worker startup)
```

---

## API Endpoints

### Start Global Test
```http
POST /globalTest
Headers:
  x-admin-key: <ADMIN_API_KEY>
Body:
  {
    "sourceCPeopleSearchConnectionMessageId": "uuid"
  }
```

### Cleanup Orphaned Workers
```http
POST /globalTest/cleanup-orphaned-workers
Headers:
  x-admin-key: <ADMIN_API_KEY>
```

### Get Orphaned Data
```http
GET /globalTest/orphaned
Headers:
  x-admin-key: <ADMIN_API_KEY>
```

### Cleanup Orphaned Data (Async)
```http
DELETE /globalTest/orphaned
Headers:
  x-admin-key: <ADMIN_API_KEY>
```

---

## Files Modified

1. `worker_classes/workerManager.js`
   - Modified `startWorkers()` to exclude test workers
   - Added `cleanupOrphanedTestWorkers()` function

2. `index.js`
   - Added cleanup call in `initializeWorkerProcesses()`

3. `routes/globalTest.js`
   - Added POST `/cleanup-orphaned-workers` endpoint

4. `worker_classes/worker.js`
   - Added try-catch fallback for logger creation

5. `utilities/winston/winston.js`
   - Fixed `ensureLogDirectory()` to return actual directory
   - Fixed `enhanceMeta()` to handle non-object metadata

6. `documentation/GLOBAL_TEST_ANALYSIS.md` (new)
   - Complete flow analysis

7. `documentation/GLOBAL_TEST_LIFECYCLE_FIXES.md` (this file)
   - Complete fix documentation
