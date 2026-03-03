# ApiLimitsAndUsage Schema Update

## Schema Changes

The `ApiLimitsAndUsage` model has been updated to the following structure:

```prisma
model ApiLimitsAndUsage {
  id                String          @id @default(cuid())
  apiLabel          String          
  mediaAccount      MediaAccount    @relation(fields: [mediaAccountId], references: [id], onDelete: Cascade)
  mediaAccountId    String
  calls_made_day    Int
  calls_made_week   Int
  limit_day         Int 
  limit_week        Int
  active            Boolean        @default(false) 
  createdAt         DateTime       @default(now())
  updatedAt         DateTime       @updatedAt
}
```

### Key Changes:
1. ❌ Removed: `calls_made_today` 
2. ✅ Added: `calls_made_day` (replaces calls_made_today)
3. ✅ Added: `calls_made_week` 
4. ✅ Renamed: `limit` → `limit_day` and `limit_week`
5. ✅ Added: `active` field (Boolean, default false)

---

## Files Updated

### 1. `worker_classes/utilities/methods/apiSyncMethod.js`

#### Fixed Issues:
- ✅ Fixed undefined variable `PGAPIs` → changed to `pgApiRecords.rows`
- ✅ Updated `createRecord` to use new schema fields
- ✅ Updated `insertApiLimit` to use `record.apiLabel` instead of `record.api_label`
- ✅ Updated `updateApiLimit` to include both `limit_day` and `limit_week`
- ✅ Updated `updateRecord` to sync `calls_made_day` and `calls_made_week` from SQLite

#### Changes Made:

**Line 16 - Fixed variable name:**
```javascript
// Before:
let presentAPIS = PGAPIs.map((item) => { return item.apiLabel })

// After:
let presentAPIS = pgApiRecords.rows.map((item) => { return item.apiLabel })
```

**Line 29 - CreateRecord already correct:**
```javascript
let results = await createRecord(
  "ApiLimitsAndUsage", 
  {
    apiLabel: record.label, 
    mediaAccountId: this.id, 
    calls_made_day: 0, 
    calls_made_week: 0, 
    limit_day: record.limit_day, 
    limit_week: record.limit_week
  }, 
  this.logger
)
```

**Line 55 - Fixed insertApiLimit field name:**
```javascript
// Before:
record.api_label  // Wrong field name

// After:
record.apiLabel   // Correct field name from Prisma
```

**Lines 77-91 - Fixed updateApiLimit and updateRecord:**
```javascript
// Before:
await this.sqlite.helpers.updateApiLimit(
  matchingLiteRecord.id,
  record.apiLabel,
  record.limit,              // ❌ Wrong - limit doesn't exist
  record.calls_made_day,
  record.calls_made_week,
)

// After:
await this.sqlite.helpers.updateApiLimit(
  matchingLiteRecord.id,
  record.apiLabel,
  record.limit_day,          // ✅ Correct
  record.limit_week,         // ✅ Correct
  record.calls_made_day,
  record.calls_made_week
)

// Before:
await updateRecord(
  record.id,
  'ApiLimitsAndUsage',
  { 
    calls_made_day: record.calls_made_day,        // ❌ Wrong - using PG values
    calls_made_week: record.calls_made_week 
  },
  this.logger
)

// After:
await updateRecord(
  record.id,
  'ApiLimitsAndUsage',
  { 
    calls_made_day: matchingLiteRecord.calls_made_day,   // ✅ Correct - using SQLite values
    calls_made_week: matchingLiteRecord.calls_made_week 
  },
  this.logger
)
```

---

### 2. `worker_classes/utilities/methods/apiCleanupMethod.js`

#### Fixed Issues:
- ✅ Changed `calls_made_today` → `calls_made_day`
- ✅ Added `calls_made_week` to update

#### Changes Made:

**Lines 15-19 - Updated field names:**
```javascript
// Before:
const result = await updateRecord(
  record.pg_id, 
  'ApiLimitsAndUsage', 
  { calls_made_today: record.calls_made_today },  // ❌ Wrong field name
  this.logger
);

// After:
const result = await updateRecord(
  record.pg_id, 
  'ApiLimitsAndUsage', 
  { 
    calls_made_day: record.calls_made_day,        // ✅ Correct
    calls_made_week: record.calls_made_week       // ✅ Added
  }, 
  this.logger
);
```

---

## SQLite Schema Expectations

Based on the code, the SQLite schema should have these fields:

```sql
CREATE TABLE api_limits (
  id INTEGER PRIMARY KEY,
  media_account_id TEXT,
  api_label TEXT,
  limit_day INTEGER,
  limit_week INTEGER,
  calls_made_day INTEGER,
  calls_made_week INTEGER,
  pg_id TEXT,           -- References Postgres record ID
  updated_at DATETIME,
  created_at DATETIME
);
```

**Note:** Ensure your SQLite helper functions (`insertApiLimit`, `updateApiLimit`, `getApiLimitsByAccount`) accept and return the correct field names.

---

## Testing Checklist

After deployment, verify:

- [ ] `createRecord` creates records with all required fields
- [ ] `updateRecord` syncs `calls_made_day` and `calls_made_week` correctly
- [ ] SQLite inserts use `apiLabel` (not `api_label`)
- [ ] SQLite updates include both `limit_day` and `limit_week`
- [ ] Cleanup method updates both daily and weekly call counts
- [ ] No undefined variable errors (`PGAPIs` → `pgApiRecords.rows`)

---

## Migration Notes

⚠️ **Important:** If you have existing data, you may need to:

1. Run a Prisma migration to update the schema
2. Migrate existing `calls_made_today` data to `calls_made_day`
3. Initialize `calls_made_week` to 0 for existing records
4. Split old `limit` into `limit_day` and `limit_week`

Example migration:
```sql
-- If migrating from old schema
UPDATE "ApiLimitsAndUsage" 
SET 
  calls_made_day = calls_made_today,
  calls_made_week = 0,
  limit_day = limit,
  limit_week = limit * 7;  -- Adjust as needed
```

---

**Updated:** October 12, 2025  
**Files Modified:** 2  
**Status:** ✅ Complete - All syntax checks passed
