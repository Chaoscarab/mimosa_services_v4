# Quick Reference: Monthly API Limits Implementation

## What Was Added

Three new fields to API limit tracking:
- `limit_month` - Monthly API call limit (integer, default 0)
- `limit_set_month` - Account-specific monthly override (integer, nullable)
- `calls_made_month` - Current month's API calls (integer, default 0)

## Key Files Changed

### Core Database Changes
1. **createWALConnection.js** - SQLite table + helper functions
2. **queryBuilder.js** - Added monthStartApiReset() for resets
3. **startMonthCleanup.js** - NEW: Monthly cleanup job

### Synchronization Logic  
4. **apiSyncMethod.js** - Includes month fields in sync
5. **apiCleanupMethod.js** - Updates calls_made_month

### All 8 Job Handlers Updated
6. **createLNPost.js**
7. **getLinkedinSearchId.js**
8. **sendLNInvites.js**
9. **recentInviteSync.js**
10. **inviteTest.js**
11. **inviteSync.js**
12. **seedDb.js** - Test data with monthly limits

## How It Works

### During API Call
```javascript
// Increment all counters
calls_made_day++
calls_made_week++
calls_made_month++

// Check all limits
if (calls_made_day >= limit_day ||
    calls_made_week >= limit_week ||
    calls_made_month >= limit_month) {
  // API limit reached, trigger cleanup
  apiLimitReachedCleanup()
}
```

### Monthly Reset (1st of month)
```javascript
await startMonthCleanup()  // Called by job scheduler
// Executes: UPDATE ApiLimitsAndUsage SET calls_made_month = 0
```

### Configuration Example
```javascript
{
  label: 'LINKEDIN_CREATE_POST',
  limit_day: 1,
  limit_week: 5,
  limit_month: 20,      // NEW: 20 per month
  limit_set_day: null,
  limit_set_week: null,
  limit_set_month: null // NEW: Can override per account
}
```

## Parameter Order (Important!)

### insertApiLimit() - 18 params
```
account_id, api_label, limit_day, limit_week, limit_month,
limit_set_day, limit_set_week, limit_set_month,
delay_min, delay_max, priority,
week_constraint, day_constraint, active,
calls_made_day, calls_made_week, calls_made_month, pg_id
```

### updateApiLimit() - 16 params + id
```
id, limit_day, limit_week, limit_month,
limit_set_day, limit_set_week, limit_set_month,
delay_min, delay_max, priority,
week_constraint, day_constraint, active,
calls_made_day, calls_made_week, calls_made_month
```

## Testing Checklist

- [ ] SQLite table has 3 new columns
- [ ] New API records include month fields
- [ ] Monthly limit prevents API calls when exceeded
- [ ] Monthly reset fires on 1st of month
- [ ] PostgreSQL-SQLite sync includes month fields
- [ ] Test data loads with monthly limits
- [ ] All 8 job handlers accept new parameters
- [ ] Limit checks use all 3 conditions (day/week/month)

## Integration Steps (If Starting Fresh)

1. Database auto-creates table on startup with new columns
2. apiSyncMethod creates records with month fields from config
3. Job scheduler adds monthly cleanup (runs 1st of month)
4. All existing functionality preserved
5. Zero breaking changes

## Rollback Notes

If needed to remove:
1. Remove `calls_made_month` from all updateApiLimit() calls
2. Remove month parameters from helper function signatures
3. Remove prepared statement changes
4. Remove `monthStartApiReset()` query
5. All job handlers revert to 2-limit checking

(Not recommended - easier to just leave zero monthly limits)

## Performance Impact

- ✅ Minimal - one extra integer column per record
- ✅ One additional parameter in update statements
- ✅ Monthly reset is single bulk UPDATE query
- ✅ No new indexes required
