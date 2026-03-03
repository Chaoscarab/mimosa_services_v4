# API Limits Table Access Functions

This document lists all functions and files that access the `apilimits` SQLite table and `ApiLimitsAndUsage` PostgreSQL table.

## Table Schema

### SQLite (`apilimits`)
```sql
CREATE TABLE apilimits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id TEXT NOT NULL,
    api_label TEXT NOT NULL,
    limit_day INTEGER DEFAULT 0,
    limit_week INTEGER DEFAULT 0,
    limit_set_day INTEGER,
    limit_set_week INTEGER,
    delay_min INTEGER DEFAULT 1000,
    delay_max INTEGER DEFAULT 3000,
    priority INTEGER,
    week_constraint INTEGER DEFAULT 0,
    day_constraint INTEGER DEFAULT 0,
    active INTEGER DEFAULT 0,
    pg_id TEXT NOT NULL,
    calls_made_day INTEGER DEFAULT 0,
    calls_made_week INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
```

### PostgreSQL (`ApiLimitsAndUsage`)
```prisma
model ApiLimitsAndUsage {
  id                String          @id @default(cuid())
  apiLabel          String          
  mediaAccount      MediaAccount    @relation(fields: [mediaAccountId], references: [id], onDelete: Cascade)
  mediaAccountId    String
  calls_made_day    Int
  calls_made_week   Int
  limit_day         Int
  limit_set_day     Int?
  limit_week        Int
  limit_set_week    Int?
  delay_min         Int
  delay_max         Int
  priority          Int?
  week_constraint   Boolean        @default(false)
  day_constraint    Boolean        @default(false)
  active            Boolean        @default(false) 
  createdAt         DateTime       @default(now())
  updatedAt         DateTime       @updatedAt
}
```

## SQLite Database Functions

### Location: `utilities/database/better-sqlite/createWALConnection.js`

#### Prepared Statements (queries object)
- **`insertApiLimit`**: Insert new API limit record
  - SQL: `INSERT INTO apilimits (account_id, api_label, limit_day, limit_week, limit_set_day, limit_set_week, delay_min, delay_max, priority, week_constraint, day_constraint, active, calls_made_day, calls_made_week, pg_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`

- **`getApiLimitById`**: Get single API limit by ID
  - SQL: `SELECT * FROM apilimits WHERE id = ?`

- **`getApiLimitsByAccount`**: Get all API limits for an account
  - SQL: `SELECT * FROM apilimits WHERE account_id = ?`

- **`updateApiLimit`**: Update existing API limit record
  - SQL: `UPDATE apilimits SET limit_day = ?, limit_week = ?, limit_set_day = ?, limit_set_week = ?, delay_min = ?, delay_max = ?, priority = ?, week_constraint = ?, day_constraint = ?, active = ?, calls_made_day = ?, calls_made_week = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`

- **`deleteApiLimit`**: Delete API limit by ID
  - SQL: `DELETE FROM apilimits WHERE id = ?`

#### Helper Functions (helpers object)
- **`insertApiLimit(account_id, api_label, limit_day, limit_week, limit_set_day, limit_set_week, delay_min, delay_max, priority, week_constraint, day_constraint, active, calls_made_day, calls_made_week, pg_id)`**
  - Inserts a new API limit record with retry logic
  - Returns: Promise resolving to insert result

- **`getApiLimitById(id)`**
  - Gets a single API limit record by ID
  - Returns: Promise resolving to single record or null

- **`getApiLimitsByAccount(account_id)`**
  - Gets all API limit records for a specific account
  - Returns: Promise resolving to array of records

- **`getApiLimitsByJob(account_id, api_label)`**
  - Gets API limit records filtered by account and API label
  - Returns: Promise resolving to array of matching records

- **`updateApiLimit(id, limit_day, limit_week, limit_set_day, limit_set_week, delay_min, delay_max, priority, week_constraint, day_constraint, active, calls_made_day, calls_made_week)`**
  - Updates an existing API limit record
  - Returns: Promise resolving to update result

- **`deleteApiLimit(id)`**
  - Deletes an API limit record by ID
  - Returns: Promise resolving to delete result

## Worker Class Methods

### Location: `worker_classes/utilities/methods/apiManagementMethods/`

#### `apiSyncMethod.js`
**Function**: `apiSyncMethod()`
- **Purpose**: Synchronizes API limits between PostgreSQL and SQLite
- **Operations**:
  - Calls `getApiLimitsByAccount(this.id)` to get existing SQLite records
  - Reads PostgreSQL `ApiLimitsAndUsage` records
  - Creates missing API records in PostgreSQL
  - Calls `insertApiLimit()` for new records in SQLite
  - Calls `updateApiLimit()` to sync changes between databases
  - Updates PostgreSQL via `updateRecord()` when SQLite is newer

#### `apiCleanupMethod.js`
**Function**: `apiCleanupMethod()`
- **Purpose**: Resets daily/weekly API call counters
- **Operations**:
  - Calls `getApiLimitsByAccount(this.id)` to get all API limits
  - Resets `calls_made_day` and `calls_made_week` counters
  - Updates both SQLite and PostgreSQL records

#### `apiCrudMethods.js`
**Function**: `getApiMethod(apiLabel)`
- **Purpose**: Retrieves API limit configuration for a specific API
- **Operations**:
  - Calls `getApiLimitsByJob(this.id, apiLabel)`
  - Returns first matching record or throws error if not found

### Location: `worker_classes/utilities/methods/schedulingMethods/`

#### `getScheduledTasks.js`
**Function**: `getScheduledTasks()`
- **Purpose**: Retrieves scheduled tasks and checks API limits
- **Operations**:
  - Calls `getApiLimitsByAccount(this.id)` to get API configurations
  - Uses API limits to schedule tasks appropriately

## Job Handlers

### Location: `worker_classes/utilities/jobHandlers/`

#### `createLNPost.js`
**Function**: `createLNPost()`
- **Purpose**: Creates LinkedIn posts
- **Operations**:
  - Gets API params via `getApiMethod('LINKEDIN_CREATE_POST')`
  - Calls `updateApiLimit()` after each post to increment counters
  - Checks if limits are reached and triggers cleanup

#### `getLinkedinSearchId.js`
**Function**: `getLinkedinSearchId()`
- **Purpose**: Performs LinkedIn search parameter retrieval
- **Operations**:
  - Gets API params via `getApiMethod('LINKEDIN_GET-SEARCH-PARAMS')`
  - Calls `updateApiLimit()` after search to increment counters

#### `sendLNInvites.js`
**Function**: `sendLNInvites()`
- **Purpose**: Sends LinkedIn connection invitations
- **Operations**:
  - Gets API params via `getApiMethod('LINKEDIN_INVITE_CLASSIC')` and `getApiMethod('LINKEDIN_CLASSIC_PEOPLE_SEARCH')`
  - Calls `updateApiLimit()` twice:
    1. After performing searches (increments by number of results)
    2. After sending each invitation (increments by 1)
  - Checks if limits are reached and triggers cleanup

## PostgreSQL Database Functions

### Location: `utilities/database/postgres/queries/CorePgCRUD.js`

#### Generic CRUD Operations on `ApiLimitsAndUsage`
- **`createRecord("ApiLimitsAndUsage", options, logger)`**
  - Creates new API limit record in PostgreSQL
  
- **`readRecord("ApiLimitsAndUsage", {mediaAccountId}, logger)`**
  - Reads API limit records for a media account
  
- **`updateRecord(id, "ApiLimitsAndUsage", fields, logger)`**
  - Updates specific fields in an API limit record
  
- **`deleteRecord(id, "ApiLimitsAndUsage", logger)`**
  - Deletes an API limit record

## Data Flow

### Synchronization Flow
1. Worker starts → `performInitialSync()` → `apiSyncMethod()`
2. `apiSyncMethod()` reads both PostgreSQL and SQLite records
3. Missing records are created in both databases
4. Records are compared by `updatedAt` timestamp
5. Newer records overwrite older ones in either direction

### API Call Flow
1. Job handler (e.g., `createLNPost`) needs to perform API operation
2. Gets API configuration via `getApiMethod(apiLabel)`
3. Checks if limits are exceeded before proceeding
4. Performs the API operation
5. Calls `updateApiLimit()` to increment call counters
6. Checks if limit is now reached
7. If limit reached, calls `apiLimitReachedCleanup()`

### Cleanup Flow
1. `apiCleanupMethod()` triggered daily/weekly
2. Retrieves all API limits via `getApiLimitsByAccount()`
3. Resets appropriate counters (daily/weekly)
4. Updates both SQLite and PostgreSQL

## Important Notes

### Boolean to Integer Conversion
When syncing between PostgreSQL (Boolean) and SQLite (Integer):
- **PostgreSQL → SQLite**: `record.week_constraint ? 1 : 0`
- **SQLite → PostgreSQL**: `matchingLiteRecord.week_constraint === 1`

### Field Name Differences
- **PostgreSQL**: Uses camelCase (e.g., `apiLabel`, `mediaAccountId`)
- **SQLite**: Uses snake_case (e.g., `api_label`, `account_id`)

### Null Handling
- `limit_set_day`, `limit_set_week`, and `priority` can be null in both databases
- When inserting, pass `null` explicitly if not set

### Update Patterns
All `updateApiLimit()` calls must include all 13 parameters in this order:
1. id
2. limit_day
3. limit_week
4. limit_set_day
5. limit_set_week
6. delay_min
7. delay_max
8. priority
9. week_constraint
10. day_constraint
11. active
12. calls_made_day
13. calls_made_week

## Files Modified for Schema Update

1. `utilities/database/better-sqlite/createWALConnection.js`
   - Updated table schema
   - Updated prepared statements
   - Updated helper functions

2. `worker_classes/utilities/methods/apiManagementMethods/apiSyncMethod.js`
   - Updated insertApiLimit calls
   - Updated updateApiLimit calls
   - Added new fields to PostgreSQL record creation

3. `worker_classes/utilities/jobHandlers/createLNPost.js`
   - Updated updateApiLimit call

4. `worker_classes/utilities/jobHandlers/getLinkedinSearchId.js`
   - Updated updateApiLimit call

5. `worker_classes/utilities/jobHandlers/sendLNInvites.js`
   - Updated two updateApiLimit calls

## Testing Checklist

- [ ] Verify SQLite table creation with new schema
- [ ] Test apiSyncMethod synchronization
- [ ] Test createLNPost API limit updates
- [ ] Test getLinkedinSearchId API limit updates
- [ ] Test sendLNInvites API limit updates (both occurrences)
- [ ] Verify boolean/integer conversion works correctly
- [ ] Test API cleanup method resets counters properly
- [ ] Verify PostgreSQL and SQLite stay in sync
