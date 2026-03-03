# PostgreSQL Column Name Case Sensitivity Fix

## Problem

PostgreSQL was throwing errors:
```
column "mediaaccountid" does not exist
```

Even though the table has a column named `"mediaAccountId"` (camelCase).

## Root Cause

PostgreSQL treats unquoted identifiers as **case-insensitive** and converts them to lowercase. When you write:

```sql
SELECT * FROM "ApiLimitsAndUsage" WHERE mediaAccountId = $1
```

PostgreSQL interprets this as:
```sql
SELECT * FROM "ApiLimitsAndUsage" WHERE mediaaccountid = $1
```

But the actual column name is `"mediaAccountId"` (with mixed case), so it fails.

## Solution

**Always quote column names in SQL queries when using camelCase:**

### ❌ Incorrect (Before)
```javascript
// readRecord function
filter += `${key} = $${x}`;  // Unquoted column name

// queryBuilder.js
text: `SELECT id FROM scheduled_posts WHERE mediaAccountId = $1`
```

### ✅ Correct (After)
```javascript
// readRecord function
filter += `"${key}" = $${x}`;  // Quoted column name

// queryBuilder.js
text: `SELECT id FROM scheduled_posts WHERE "mediaAccountId" = $1`
```

## Files Fixed

### 1. `utilities/database/postgres/queries/CorePgCRUD.js`
**Function:** `readRecord()`
- **Line 218:** Changed `filter += \`${key} = $${x}\`` to `filter += \`"${key}" = $${x}\``
- This ensures all WHERE clause column names are properly quoted

### 2. `utilities/database/postgres/query_builders/queryBuilder.js`
**Function:** `getPosts()`
- Changed `WHERE mediaAccountId = $1` to `WHERE "mediaAccountId" = $1`
- Changed `DATE(postDate)` to `DATE("postDate")`

## Verification

All other CRUD functions were already correctly quoting column names:
- ✅ `createRecord()` - Uses `"${key}"` in INSERT statements
- ✅ `updateRecord()` - Uses `"${key}"` in SET clauses
- ✅ `deleteManyRecords()` - Uses `"${key}"` in WHERE clauses

## Testing

After deploying this fix, the worker initialization should succeed:

```bash
# Deploy
cd /home/ubuntu/mimosa_services_v3
git pull
pm2 reload ecosystem.config.js

# Verify logs - should see successful API sync
pm2 logs mimosa-services --lines 50 | grep "api sync"
```

### Expected Success Logs:
```json
{"level":"info","message":"Beginning api sync"}
{"level":"info","message":"retrieving api sqlite records"}
{"level":"info","message":"retreiving postgres records"}
// No more "column mediaaccountid does not exist" errors
```

## PostgreSQL Best Practices

### When to Quote Identifiers

**Always quote when:**
- Using camelCase: `"mediaAccountId"`
- Using reserved keywords: `"user"`, `"order"`
- Names with spaces: `"Full Name"`
- Mixed case matters: `"ApiLimitsAndUsage"`

**No need to quote when:**
- Using lowercase only: `user_id`, `created_at`
- Following PostgreSQL naming conventions (snake_case)

### Recommendation

For future tables, consider using PostgreSQL's conventional snake_case naming:
- `mediaAccountId` → `media_account_id`
- `ApiLimitsAndUsage` → `api_limits_and_usage`

This avoids the need for quotes and prevents case-sensitivity issues.

## Impact

This fix resolves the worker initialization failure that was preventing:
- API sync operations
- Media account monitoring
- LinkedIn automation features

Workers can now successfully:
1. Start and initialize
2. Sync API limits from database
3. Monitor account activity
4. Process scheduled posts
