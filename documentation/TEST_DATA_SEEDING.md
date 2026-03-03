# 4-Week Test Data Seeding

This module provides comprehensive functions to seed test data for 4-week simulation testing.

## Overview

The seeding system creates:
- **Test MediaAccount** with User, Workspace, and API limits
- **Scheduled Posts** for every weekday over 30 days + days to next Sunday
- **Invite Sequences** by cloning existing CPeopleSearch configurations

## Files

- `routes/globalTestUtilities/seedDb.js` - Core seeding functions
- `routes/test.js` - REST API endpoints for seeding
- `scripts/seed-test-data.js` - CLI tool for seeding

## Usage

### Option 1: CLI Script (Recommended for Development)

```powershell
# Create complete test environment (MediaAccount + Posts + Invites)
node scripts/seed-test-data.js full

# Create test environment with specific invite source
node scripts/seed-test-data.js full --sourceId=<CPeopleSearchConnectionMessage-ID>

# Create only MediaAccount
node scripts/seed-test-data.js media-account

# Seed posts for existing account
node scripts/seed-test-data.js posts --mediaAccountId=xxx --workspaceId=yyy

# Seed invites for existing account
node scripts/seed-test-data.js invites --targetMediaAccountId=xxx --sourceId=yyy

# Show help
node scripts/seed-test-data.js help
```

### Option 2: REST API Endpoints

All endpoints are available at `/api/test/seed/*` and are protected by dev-only middleware.

#### Get Seeding Info
```http
GET /api/test/seed/info
```

Returns information about what will be seeded (number of days, posts, etc.)

#### Create Test MediaAccount
```http
POST /api/test/seed/media-account
```

Creates a complete test MediaAccount with:
- User account
- Workspace
- MediaAccount with API limits

**Response:**
```json
{
  "success": true,
  "message": "Test MediaAccount created successfully",
  "data": {
    "userId": "clxy...",
    "workspaceId": "clxy...",
    "mediaAccountId": "clxy...",
    "providerId": "test-provider-..."
  }
}
```

#### Seed Scheduled Posts
```http
POST /api/test/seed/posts
Content-Type: application/json

{
  "mediaAccountId": "clxy...",
  "workspaceId": "clxy..."
}
```

Creates scheduled posts for every weekday over the next 30 days + days to Sunday.

Each post includes:
- Text: `"test post for date: YYYY-MM-DD"`
- External Link: `"https://example.com/test-header-day-N"`
- Test image uploaded to S3 as `"test-image-day-N.png"`
- Linked AccountFile record

**Response:**
```json
{
  "success": true,
  "message": "Successfully seeded 22 scheduled posts",
  "data": {
    "postsCreated": 22,
    "posts": [...]
  }
}
```

#### Seed Invite Sequences
```http
POST /api/test/seed/invites
Content-Type: application/json

{
  "targetMediaAccountId": "clxy...",
  "sourceCPeopleSearchConnectionMessageId": "clxy..."
}
```

Clones an existing invite sequence configuration to a new MediaAccount.

Creates:
- New CPeopleSearch (copy of source)
- New ConnectionMessage (copy of source)
- Multiple CPeopleSearchConnectionMessage join records (one per weekday for 4 weeks)

**Response:**
```json
{
  "success": true,
  "message": "Successfully seeded invite sequences",
  "data": {
    "peopleSearchId": "clxy...",
    "connectionMessageId": "clxy...",
    "scheduledInvites": 22,
    "schedules": [...]
  }
}
```

#### Seed Full Test Environment
```http
POST /api/test/seed/full
Content-Type: application/json

{
  "sourceCPeopleSearchConnectionMessageId": "clxy..." // optional
}
```

Creates everything: MediaAccount + Posts + Invites (if source provided).

**Response:**
```json
{
  "success": true,
  "message": "Full test environment created successfully",
  "data": {
    "user": { "id": "clxy...", "email": "..." },
    "workspace": { "id": "clxy...", "name": "..." },
    "mediaAccount": { "id": "clxy...", "providerId": "...", "name": "..." },
    "posts": { "count": 22, "dateRange": {...} },
    "invites": { "peopleSearchId": "...", "connectionMessageId": "...", "scheduledCount": 22 }
  }
}
```

### Option 3: Direct Function Import

```javascript
const {
    createTestMediaAccount,
    seedScheduledPosts,
    seedInviteSequence,
    seedFullTestData
} = require('./routes/globalTestUtilities/seedDb');

// Create test account
const { user, workspace, mediaAccount } = await createTestMediaAccount();

// Seed posts
const posts = await seedScheduledPosts(mediaAccount.id, workspace.id);

// Seed invites (requires existing CPeopleSearchConnectionMessage ID)
const inviteData = await seedInviteSequence(
    mediaAccount.id,
    'existing-cpeoplesearch-connectionmessage-id'
);

// Or do everything at once
const fullResult = await seedFullTestData('optional-source-id');
```

## What Gets Created

### MediaAccount Creation
1. **User** with test credentials
2. **Workspace** owned by the user
3. **MediaAccount** linked to workspace
4. **API Limits** for:
   - LINKEDIN_CREATE_POST (1/day, 5/week)
   - LINKEDIN_INVITE_CLASSIC (15/day, 100/week)
   - LINKEDIN_CLASSIC_PEOPLE_SEARCH (20/day, 100/week)

### Post Seeding
For each **weekday** in the next 30 days + days to next Sunday:
1. **Test image** uploaded to S3 (`test-image-day-N.png`)
2. **AccountFile** record created
3. **Scheduled post** created with:
   - Text: `"test post for date: YYYY-MM-DD"`
   - External link: `"https://example.com/test-header-day-N"`
   - PostDate set to the target date
4. **PostFile** join record linking post to file

### Invite Seeding
For each **weekday** in the next 30 days + days to next Sunday:
1. **CPeopleSearch** cloned from source (one-time)
2. **ConnectionMessage** cloned from source (one-time)
3. **CPeopleSearchConnectionMessage** join record for each day with:
   - Scheduled date set
   - isActive = true
   - isCompleted = false

## Date Calculations

The system calculates the appropriate date range:
- **Base**: 30 days from today
- **Extension**: Plus days needed to reach the next Sunday
- **Filtering**: Only weekdays (Monday-Friday) are included

Example on a Wednesday:
- Today: Wednesday, Nov 25, 2025
- Base period: 30 days → Dec 25, 2025
- Next Sunday from Dec 25: Dec 28, 2025
- Total days: 30 + 3 = 33 days
- Weekdays only: ~23-24 posts/invites

## Security

Test routes are protected by `devOnlyMiddleware`:
- **Development**: All routes accessible
- **Production**: Routes return 403 unless `config.dev.allowTestRoutes = true`

## Dependencies

Required test file:
- `routes/globalTestUtilities/testImage.png` - Sample image for post attachments

## Testing Your Seeded Data

After seeding, you can test with the practical 4-week test:

```powershell
# Start your application
npm start

# In another terminal, run the practical test
node test/practical-4-week-test.js run-day 1

# Let your workers process tasks, then press Enter

# Continue for subsequent days
node test/practical-4-week-test.js run-day 2
# ...etc
```

Or use the integration test with time manipulation:

```powershell
node test/integration-4-weeks.js
```

## Cleanup

To remove test data, use standard database operations or create cleanup functions:

```javascript
// Delete test accounts (example)
const { deleteManyRecords } = require('./utilities/database/postgres/queries/CorePgCRUD');

await deleteManyRecords('User', { 
  email: { $like: 'test-user-%@mimosa-test.local' } 
});
```

## Troubleshooting

### Missing Test Image
Error: `Test image not found at: ...`

**Solution**: Ensure `routes/globalTestUtilities/testImage.png` exists. You can use any PNG file.

### Database Connection Issues
Error: `Circuit breaker is open`

**Solution**: Check your PostgreSQL connection and ensure the database is accessible.

### S3 Upload Failures
Error: `Failed to upload test image`

**Solution**: Verify AWS credentials and S3 bucket configuration in your config file.

### Unique Constraint Violations
Error: `duplicate key value violates unique constraint`

**Solution**: The system uses timestamps to ensure uniqueness, but if running multiple seeds rapidly, you may hit conflicts. Wait a few seconds between runs.

## Examples

### Basic 4-Week Test Setup
```powershell
# 1. Seed complete test environment
node scripts/seed-test-data.js full

# 2. Note the MediaAccount ID from output
# 3. Start your application
npm start

# 4. Monitor worker logs to see it process scheduled posts
```

### Test With Existing Invite Configuration
```powershell
# 1. Find an existing CPeopleSearchConnectionMessage ID from your database
# 2. Seed with that configuration
node scripts/seed-test-data.js full --sourceId=clxy123abc456

# 3. Workers will now process both posts AND invites over 4 weeks
```

### Add More Posts to Existing Account
```powershell
# If you already have a test account and want more posts
node scripts/seed-test-data.js posts \
  --mediaAccountId=clxy456def789 \
  --workspaceId=clxy789ghi012
```

## Notes

- All test data uses unique CUIDs to avoid conflicts
- Test images are named with day numbers for easy identification
- Scheduled dates are set to midnight (00:00:00) of each day
- Weekend dates are skipped to simulate realistic business usage
- API limits start at 0 calls (ready for testing)
