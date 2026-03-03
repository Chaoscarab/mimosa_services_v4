# Quick Start: 4-Week Test Data Seeding

## TL;DR - Get Testing in 30 Seconds

```powershell
# Create everything (MediaAccount + 22 posts with images)
node scripts/seed-test-data.js full

# Save the MediaAccount ID and Provider ID from output
# Start your app and watch it process posts over 4 weeks!
```

## What You Get

✅ **Test User** with email like `test-user-1732579200000@mimosa-test.local`  
✅ **Test Workspace** named `Test Workspace 1732579200000`  
✅ **Test MediaAccount** for LinkedIn with Provider ID  
✅ **API Limits** configured (posts, invites, searches)  
✅ **22 Scheduled Posts** (weekdays only) with test images  
✅ **S3 Images** uploaded as `test-image-day-1.png`, `test-image-day-2.png`, etc.

## Usage Options

### 1. CLI (Easiest)
```powershell
node scripts/seed-test-data.js full
```

### 2. REST API
```powershell
# Start your app first
npm start

# Then use curl or Postman
curl -X POST http://localhost:3000/api/test/seed/full
```

### 3. From Code
```javascript
const { seedFullTestData } = require('./routes/globalTestUtilities/seedDb');
const result = await seedFullTestData();
console.log(result.mediaAccount.id);
```

## Test Your Seeded Data

### Automated Testing
```powershell
# Start app
npm start

# In another terminal
node test/practical-4-week-test.js run-day 1
# Press Enter when done
node test/practical-4-week-test.js run-day 2
# ... continue for 28 days
node test/practical-4-week-test.js report
```

### Manual Testing
1. Start your application
2. Watch logs: `logs/worker-<provider-id>/`
3. Check database: `SELECT * FROM scheduled_posts WHERE posted IS NULL`
4. Monitor S3 bucket for uploaded images

## With Invites

If you have an existing CPeopleSearch configuration:

```powershell
# Get the CPeopleSearchConnectionMessage ID from your database
node scripts/seed-test-data.js full --sourceId=clxy123abc456

# Now you'll get posts AND invites scheduled
```

## Files Created

### Database Records
- 1 User
- 1 Workspace  
- 1 MediaAccount
- 3 ApiLimitsAndUsage entries
- ~22 scheduled_posts (weekdays over 4 weeks)
- ~22 account_files
- ~22 post_files (join records)
- Optional: CPeopleSearch + ConnectionMessage + join records for invites

### S3 Files
- `<uuid>-test-image-day-1.png`
- `<uuid>-test-image-day-2.png`
- ... (one per weekday)

## API Endpoints

- `GET /api/test/seed/info` - See what will be created
- `POST /api/test/seed/media-account` - Just create account
- `POST /api/test/seed/posts` - Just create posts (need account ID)
- `POST /api/test/seed/invites` - Just create invites (need account ID + source)
- `POST /api/test/seed/full` - Create everything

## Common Issues

**"Test image not found"**  
→ File exists at `routes/globalTestUtilities/testImage.png` ✅

**"Database connection failed"**  
→ Check PostgreSQL is running and config is correct

**"S3 upload failed"**  
→ Verify AWS credentials and bucket name in config

**"Routes disabled in production"**  
→ Set `config.dev.allowTestRoutes = true` or use NODE_ENV=development

## Example Output

```
🌱 Test Data Seeding Tool

Creating full test environment...

--- Test Account Created ---
User ID: clxy1234567890abcdefgh
Workspace ID: clxy2345678901bcdefghi
MediaAccount ID: clxy3456789012cdefghij
Provider ID: test-provider-1732579200000

--- Seeding Scheduled Posts ---
Creating post for day 1: Mon Nov 25 2025
✅ AccountFile created: clxy4567890123defghijk
✅ Post created: clxy5678901234efghijkl for Mon Nov 25 2025
Creating post for day 2: Tue Nov 26 2025
...

✅ Full test environment created successfully!

📊 Summary:
   User: test-user-1732579200000@mimosa-test.local
   Workspace: Test Workspace 1732579200000
   MediaAccount: Test LinkedIn Account 1732579200000
   Provider ID: test-provider-1732579200000
   Scheduled Posts: 22
   Scheduled Invites: Skipped (no source provided)

💡 To include invites, use: --sourceId=<CPeopleSearchConnectionMessage ID>
```

## Next Steps

1. **Run the seeding**: `node scripts/seed-test-data.js full`
2. **Save the Provider ID** from output
3. **Start your app**: `npm start`
4. **Create a worker** using the saved Provider ID
5. **Watch it work** - check logs and database

## Integration with Simulation Tests

After seeding data, run the 4-week simulations:

```powershell
# Logic-only test (fast, no DB)
node test/simulate-4-weeks.js

# Real application test (slow, uses DB)
node test/integration-4-weeks.js

# Manual day-by-day test (most realistic)
node test/practical-4-week-test.js run-day 1
```

---

**Ready?** Run `node scripts/seed-test-data.js full` now! 🚀
