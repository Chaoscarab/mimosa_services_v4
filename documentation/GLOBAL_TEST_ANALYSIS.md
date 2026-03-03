# Global Test Flow Analysis

## Complete Flow Trace

### 1. Global Test Creation (POST /globalTest)
```
routes/globalTest.js:router.post('/')
  ↓
seedFullTestData(sourceCPeopleSearchConnectionMessageId)
  ↓
manager.globalWorkerTest(totalDays, clientAccount)
  ↓
workerManager.js:globalWorkerTest()
  - Creates task object with testId
  - Stores in this.tasks Map
  - Calls createProcess(account, testId)
```

### 2. Worker Creation
```
workerManager.js:createProcess(account, testId?)
  ↓
new Worker('./worker_classes/worker.js')
  ↓
worker.js: const processor = new ClientWorker()
  ↓
parentPort.on('message') - waits for 'start' message
  ↓
worker.postMessage({ type: 'start', account, testObj })
  ↓
processor.start(providerId, mediaAccountId, testObj)
  - Creates AppLogger with worker-specific directory
  - Sets up date override if testObj
  - Initializes SQLite connection
  - Starts task processing loop
```

### 3. Worker Lifecycle
```
worker.js:start()
  ↓
processAvailableTasks() - continuous loop
  ↓
For each task:
  - executeTask()
  - Handle completion/failure
  - Sleep between batches
  ↓
On shutdown:
  - Complete active operations
  - Close SQLite
  - Restore Date override
  - Send 'shutdownComplete' to manager
```

### 4. Test Day Completion
```
worker.js:shutdown()
  ↓
parentPort.postMessage({ type: 'shutdownComplete', testId })
  ↓
workerManager.js: case "shutdownComplete"
  - If testId exists:
    - Increment dayCounter
    - Advance simDateVar
    - If dayCounter < daysToSimulate:
      → createProcess(account, testId) - start next day
    - Else:
      → unseedFullTestData()
      → tasks.delete(testId)
      → cleanupGlobalTest()
```

### 5. Standard Worker Initialization (Cron/Startup)
```
index.js:initializeWorkerProcesses()
  ↓
manager.startWorkers()
  ↓
Query: SELECT * FROM "MediaAccount" WHERE "subscriptionStatus" = 'active'
  ↓
For each account:
  - If processUrl matches: createProcess(account)
  - If processUrl null: update then createProcess(account)
```

## IDENTIFIED CONFLICTS

### **CRITICAL ISSUE 1: Test Workers Loaded on Startup**
**Problem:** `startWorkers()` loads ALL active MediaAccounts, including test accounts with `providerId` like 'test-provider-1234567890'

**Impact:**
- Test workers restart alongside real workers
- Test workers have no testId in manager.tasks Map
- Date override not applied
- Workers run with real date, breaking test logic
- Multiple test workers accumulate over time

**Location:** `workerManager.js:335-376`

### **CRITICAL ISSUE 2: Logger Directory Creation Race**
**Problem:** Test workers created after initial startup may fail logger initialization

**Impact:**
- `new AppLogger()` throws if directory creation fails
- Worker has null logger
- "Cannot read properties of null (reading 'info')" error
- Worker immediately crashes

**Location:** `worker.js:81` and `winston.js:607`

### **CONFLICT 3: No Cleanup for Orphaned Test Workers**
**Problem:** Server restart leaves test MediaAccounts in database

**Impact:**
- Test accounts persist
- Re-initialized on every restart
- No way to identify or clean them up
- Accumulation of zombie test data

### **CONFLICT 4: Global Test Lock Not Persisted**
**Problem:** `activeTests` Set only exists in memory

**Impact:**
- Server restart clears the Set
- Multiple concurrent tests possible after restart
- Race conditions in test data

**Location:** `globalTest.js:92`

## SOLUTIONS

### Solution 1: Filter Test Workers from Standard Startup
```javascript
// In startWorkers(), exclude test workers
const result = await pool.query(
  'SELECT * FROM "MediaAccount" WHERE "subscriptionStatus" = $1 AND "providerId" NOT LIKE $2',
  ['active', 'test-provider-%']
);
```

### Solution 2: Cleanup Orphaned Test Workers Function
Create dedicated function to:
1. Find MediaAccounts with providerId like 'test-provider-%'
2. Check if they have active tasks in manager.tasks
3. Delete accounts without active tasks
4. Called on server startup

### Solution 3: Enhanced Logger Fallback (Already Implemented)
Worker creation now has try-catch around AppLogger instantiation

### Solution 4: Test Worker Identification
Add marker to test accounts:
- Flag in database: `isTestAccount: true`
- Or rely on providerId pattern: 'test-provider-{timestamp}'
