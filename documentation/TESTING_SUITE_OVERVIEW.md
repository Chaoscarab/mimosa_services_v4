# Complete Testing Suite Overview

## What You Have Now

### 1. Test Data Seeding ✅
**Purpose**: Create realistic test data for 4-week simulations

**Files**:
- `routes/globalTestUtilities/seedDb.js` - Core functions
- `routes/test.js` - REST API endpoints
- `scripts/seed-test-data.js` - CLI tool

**Usage**:
```powershell
node scripts/seed-test-data.js full
```

**Creates**:
- MediaAccount with User, Workspace, API limits
- 22 scheduled posts (weekdays only, 30 days + to Sunday)
- Test images uploaded to S3
- Optional: Invite sequences (if source provided)

---

### 2. Algorithm Simulation (Fast) ⚡
**Purpose**: Test API limit logic and counter resets without real application

**File**: `test/simulate-4-weeks.js`

**Usage**:
```powershell
node test/simulate-4-weeks.js
```

**What it tests**:
- API counter math
- Daily/weekly reset logic
- Limit enforcement calculations
- ❌ Does NOT test real workers, database, or API calls

**Speed**: Seconds (runs 28 days in ~1 second)

---

### 3. Integration Test (Automated) 🤖
**Purpose**: Test real workers with time manipulation

**File**: `test/integration-4-weeks.js`

**Usage**:
```powershell
node test/integration-4-weeks.js
```

**What it tests**:
- ✅ Real Worker threads
- ✅ Real database queries
- ✅ Task scheduling and execution
- ⚠️ Requires time injection implementation

**Speed**: Minutes (depends on implementation)

**Status**: Framework ready, needs Worker time injection

---

### 4. Practical Day-by-Day Test (Manual) 👨‍💻
**Purpose**: Test the ACTUAL running application

**File**: `test/practical-4-week-test.js`

**Usage**:
```powershell
# Day 1
node test/practical-4-week-test.js run-day 1
# Start app, let it run, press Enter when done

# Day 2
node test/practical-4-week-test.js run-day 2
# Repeat...

# Generate report
node test/practical-4-week-test.js report
```

**What it tests**:
- ✅ Real application behavior
- ✅ Actual database changes
- ✅ Real API limit tracking
- ✅ Task execution monitoring

**Speed**: Real-time (you control the pace)

**Recommended**: ⭐ Most realistic, easiest to debug

---

## Complete Workflow

### Phase 1: Setup Test Data
```powershell
# Create test MediaAccount with 22 scheduled posts
node scripts/seed-test-data.js full

# Save the output:
# - MediaAccount ID: clxy...
# - Provider ID: test-provider-...
# - Workspace ID: clxy...
```

### Phase 2: Choose Your Test Approach

#### Option A: Quick Logic Check (1 minute)
```powershell
# Just verify algorithm logic works
node test/simulate-4-weeks.js
```

#### Option B: Manual Day-by-Day (Most Reliable)
```powershell
# Start your app
npm start

# In another terminal, run each day
node test/practical-4-week-test.js run-day 1
# Press Enter when app finishes processing

node test/practical-4-week-test.js run-day 2
# ... continue for 28 days

# Get full report
node test/practical-4-week-test.js report
```

#### Option C: Automated Integration (Advanced)
```powershell
# Requires Worker time injection implementation
node test/integration-4-weeks.js
```

---

## File Structure

```
mimosa_services_v3/
├── routes/
│   ├── test.js                          # REST API for seeding
│   └── globalTestUtilities/
│       ├── seedDb.js                    # Core seeding functions
│       └── testImage.png                # Sample image
├── scripts/
│   └── seed-test-data.js                # CLI seeding tool
├── test/
│   ├── simulate-4-weeks.js              # Algorithm logic test
│   ├── integration-4-weeks.js           # Integration test framework
│   └── practical-4-week-test.js         # Manual day-by-day test
└── documentation/
    ├── TEST_DATA_SEEDING.md             # Full seeding documentation
    └── TEST_DATA_QUICK_START.md         # Quick reference
```

---

## API Endpoints

All available at `/api/test/seed/*` (dev-only):

| Endpoint | Method | Purpose |
|----------|--------|---------|
| `/api/test/seed/info` | GET | See what will be created |
| `/api/test/seed/media-account` | POST | Create test account only |
| `/api/test/seed/posts` | POST | Create posts only (need account) |
| `/api/test/seed/invites` | POST | Create invites only (need account + source) |
| `/api/test/seed/full` | POST | Create everything |

---

## Comparison Matrix

| Feature | Algorithm Sim | Integration Test | Practical Test |
|---------|--------------|------------------|----------------|
| **Speed** | ⚡⚡⚡ Seconds | ⚡⚡ Minutes | ⚡ Real-time |
| **Real Workers** | ❌ No | ✅ Yes | ✅ Yes |
| **Real Database** | ❌ No | ✅ Yes | ✅ Yes |
| **Real API Calls** | ❌ No | ⚠️ Partial | ✅ Yes |
| **Easy to Debug** | ✅ Simple | ⚠️ Moderate | ✅ Easy |
| **Setup Required** | None | Time injection | Test data seed |
| **Use Case** | Quick logic check | Automated CI/CD | Full validation |
| **Recommended** | Quick checks | Future use | ⭐ Primary |

---

## Quick Commands Reference

```powershell
# Seed test data
node scripts/seed-test-data.js full
node scripts/seed-test-data.js full --sourceId=clxy123  # with invites

# Quick algorithm test
node test/simulate-4-weeks.js

# Manual testing (recommended)
node test/practical-4-week-test.js run-day 1
node test/practical-4-week-test.js run-day 2
# ...
node test/practical-4-week-test.js report

# Reset manual test
node test/practical-4-week-test.js reset

# Integration test (when time injection is ready)
node test/integration-4-weeks.js
```

---

## What to Test

### Posts
- ✅ Posts scheduled for correct dates (weekdays only)
- ✅ Images uploaded to S3 with correct names
- ✅ Posts created at scheduled time
- ✅ `posted` timestamp updated after creation
- ✅ S3 images deleted after successful post
- ✅ Daily/weekly API counters increment
- ✅ Counters reset at midnight/Monday

### Invites
- ✅ Invites scheduled for correct dates (weekdays only)
- ✅ Search parameters cloned correctly
- ✅ Message templates cloned correctly
- ✅ Invites sent at scheduled time
- ✅ `isCompleted` flag updated
- ✅ Daily/weekly API counters increment
- ✅ Counters respect limits

### General
- ✅ Worker loads tasks correctly
- ✅ Task queue processes in order
- ✅ Timeouts work (config.dev.timeOutOverride)
- ✅ Errors logged properly
- ✅ Socket events emitted
- ✅ Database transactions commit

---

## Troubleshooting

### Seeding Issues

**"Test image not found"**
```powershell
# Check if image exists
Test-Path "routes/globalTestUtilities/testImage.png"
# Should return: True
```

**"Database connection failed"**
```powershell
# Check PostgreSQL is running
# Verify connection string in config
```

**"S3 upload failed"**
```powershell
# Verify AWS credentials
# Check bucket name in config
# Ensure bucket exists and is accessible
```

### Testing Issues

**"Worker not processing tasks"**
```powershell
# Check worker is created and running
# Verify mediaAccountId matches
# Check logs: logs/worker-<provider-id>/
```

**"Posts not appearing"**
```sql
-- Check scheduled posts
SELECT * FROM scheduled_posts WHERE "posted" IS NULL;

-- Check post dates
SELECT "postDate", COUNT(*) FROM scheduled_posts 
GROUP BY "postDate" ORDER BY "postDate";
```

**"API counters not resetting"**
```sql
-- Check API limits
SELECT * FROM "ApiLimitsAndUsage" 
WHERE "mediaAccountId" = 'your-media-account-id';

-- Manually reset if needed
UPDATE "ApiLimitsAndUsage" 
SET "calls_made_day" = 0, "calls_made_week" = 0
WHERE "mediaAccountId" = 'your-media-account-id';
```

---

## Next Steps

1. ✅ **Seed test data** - `node scripts/seed-test-data.js full`
2. ✅ **Start your app** - `npm start`
3. ✅ **Run day 1 test** - `node test/practical-4-week-test.js run-day 1`
4. ✅ **Monitor and iterate** - Check logs, adjust, repeat
5. ✅ **Generate report** - After 28 days, see full statistics

---

## Advanced: Adding Time Injection

To enable fully automated `integration-4-weeks.js` test:

1. **Modify Worker constructor** to accept `currentDate` parameter
2. **Pass date through** all time-dependent functions
3. **Replace `new Date()`** with `this.currentDate || new Date()`
4. **Update database queries** to use injected date
5. **Test with** `node test/integration-4-weeks.js`

This allows the test to simulate 28 days in minutes instead of waiting real-time.

---

**Ready to test?** Start with: `node scripts/seed-test-data.js full` 🚀
