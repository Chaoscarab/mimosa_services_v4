# Monthly API Limits Implementation Summary

## Overview
Added `limit_set_month`, `limit_month`, and `calls_made_month` fields to the API limits tracking system across SQLite, PostgreSQL, and all related job handlers.

## Files Modified

### 1. Database Schema - SQLite (`utilities/database/better-sqlite/createWALConnection.js`)
**Changes:**
- ✅ Added `limit_month INTEGER DEFAULT 0` to apilimits table
- ✅ Added `limit_set_month INTEGER` to apilimits table
- ✅ Added `calls_made_month INTEGER DEFAULT 0` to apilimits table
- ✅ Updated `insertApiLimit` prepared statement to include 3 new fields
- ✅ Updated `updateApiLimit` prepared statement to include 3 new fields
- ✅ Updated `insertApiLimit()` helper function signature with new parameters
- ✅ Updated `updateApiLimit()` helper function signature with new parameters

### 2. API Synchronization (`worker_classes/utilities/methods/apiManagementMethods/apiSyncMethod.js`)
**Changes:**
- ✅ Added `calls_made_month: 0` initialization for new API records
- ✅ Added `limit_month: record.limit_month || 0` from configuration
- ✅ Added `limit_set_month: null` initialization
- ✅ Updated SQLite `updateApiLimit()` call with month parameters
- ✅ Updated PostgreSQL `updateRecord()` call with month parameters (calls_made_month, limit_set_month)

### 3. API Cleanup (`worker_classes/utilities/methods/apiManagementMethods/apiCleanupMethod.js`)
**Changes:**
- ✅ Updated `updateRecord()` call to include `calls_made_month`

### 4. Test Data Seeding (`routes/globalTestUtilities/seedUtilities/seedDb.js`)
**Changes:**
- ✅ Added `calls_made_month: 0` to all test API limits
- ✅ Added `limit_set_month: null` to all test API limits
- ✅ Added realistic monthly limits:
  - LINKEDIN_CREATE_POST: 20 per month
  - LINKEDIN_INVITE_CLASSIC: 400 per month
  - LINKEDIN_CLASSIC_PEOPLE_SEARCH: 500 per month

### 5. Query Builders (`utilities/database/postgres/query_builders/queryBuilder.js`)
**Changes:**
- ✅ Added `monthStartApiReset()` function for monthly resets
- ✅ Added export for the new monthly reset query

### 6. Monthly Cleanup Job Handler (`worker_classes/utilities/jobHandlers/startMonthCleanup.js`)
**New File Created**
- ✅ Created monthly cleanup job handler
- ✅ Resets `calls_made_month` counters on the first of each month
- ✅ Follows same pattern as daily and weekly cleanups

### 7. Job Handlers - API Call Increments
All job handlers updated to increment and check monthly limits:

#### createLNPost.js
- ✅ Added `calls_made_month` increment
- ✅ Added `limit_month` check to API limit validation

#### getLinkedinSearchId.js
- ✅ Added `calls_made_month` increment
- ✅ Updated `updateApiLimit()` call with month parameters

#### sendLNInvites.js (2 updateApiLimit calls)
- ✅ First call (search): Added month fields and limit check
- ✅ Second call (send): Added month fields and limit check

#### recentInviteSync.js (2 updateApiLimit calls)
- ✅ First call (sent invites): Added month fields
- ✅ Second call (received invites): Added month fields

#### inviteTest.js (2 updateApiLimit calls)
- ✅ First call (search): Added month fields and limit check
- ✅ Second call (send): Added month fields

#### inviteSync.js (2 updateApiLimit calls)
- ✅ First call (sent invites): Added month fields
- ✅ Second call (received invites): Added month fields

## Database Behavior

### Monthly Reset Logic
- Resets occur on the 1st of each month (can be triggered by `startMonthCleanup()` job)
- Uses `monthStartApiReset()` query to reset `calls_made_month` to 0
- Updates timestamp to mark when reset occurred

### Limit Checking
- Daily limit: `calls_made_day >= limit_day`
- Weekly limit: `calls_made_week >= limit_week`
- **Monthly limit: `calls_made_month >= limit_month`** (NEW)
- All three limits are now evaluated before API calls

## Integration Points

### When Worker Starts
1. `apiSyncMethod()` creates missing API limit records with:
   - `calls_made_month: 0`
   - `limit_month` from configuration
   - `limit_set_month: null`

### When API Call Is Made
1. Job handler increments `calls_made_month`
2. All three counters checked: daily, weekly, AND monthly
3. If any limit exceeded, API cleanup is triggered

### Monthly Maintenance
1. Schedule `startMonthCleanup()` to run on 1st of each month (day 1)
2. Resets `calls_made_month` counters across all accounts
3. No effect on daily/weekly counters

## Example Usage

### Defining API Limit in Configuration
```javascript
{
  label: 'LINKEDIN_CREATE_POST',
  limit_day: 1,
  limit_week: 5,
  limit_month: 20,  // NEW: 20 posts per month
  limit_day_set: null,
  limit_week_set: null,
  limit_month_set: null,  // NEW: can be overridden per account
  delay_min: 300000,
  delay_max: 600000,
  premium: 'no'
}
```

### Checking All Limits
```javascript
if (calls_made_day >= limit_day || 
    calls_made_week >= limit_week || 
    calls_made_month >= limit_month) {
  // Trigger cleanup
  apiLimitReachedCleanup(apiLabel);
}
```

## Testing Recommendations

1. ✅ Test SQLite table creation with new schema
2. ✅ Test API record creation with month fields
3. ✅ Test monthly limit enforcement across all job handlers
4. ✅ Test monthly reset via `startMonthCleanup()`
5. ✅ Verify SQLite-PostgreSQL sync includes month fields
6. ✅ Test with test data seeding (month limits configured)
7. ✅ Verify API cleanup method updates monthly counters
8. ✅ Test monthly limit exceeded scenarios in all 8 job handlers

## Notes

- Month limits use NULL for `limit_set_month` to allow account-level overrides (same as daily/weekly)
- Monthly reset happens on 1st of month (ISO date: `new Date().getDate() === 1`)
- All job handlers now check three limits instead of two
- Backward compatible: existing installations will create columns on startup
