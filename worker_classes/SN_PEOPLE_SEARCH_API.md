# Sales Navigator People Search API

## Overview

The `sn_people_search` WebSocket endpoint allows clients to perform comprehensive LinkedIn people searches using Sales Navigator. This endpoint handles complex search criteria with include/exclude filters, pagination, and real-time status updates.

## WebSocket Event

**Event Name:** `sn_people_search`

**Response Event:** `sn_people_search_response`

## Authentication

- Requires authenticated WebSocket connection
- JWT token must be provided during socket connection
- The `mediaAccountId` (LinkedIn account) is automatically extracted from the authenticated user's token
- User must have access to the specified workspace

## Request Format

### Basic Request Structure

```javascript
socket.emit('sn_people_search', {
  uuid: string,           // Unique request identifier
  workspaceId: string,    // Workspace CUID
  userId: string,         // User CUID
  searchParams: {         // Search criteria object (see below)
    // ... search parameters
  }
});
```

### Search Parameters

The `searchParams` object supports the following fields:

#### Text Search Fields
```typescript
{
  name?: string,              // Search name (for your reference)
  keywords?: string,          // Free-text keyword search
  first_name?: string,        // First name filter
  last_name?: string,         // Last name filter
  saved_search_id?: string    // Load a previously saved search
}
```

#### Location & Demographics
```typescript
{
  location?: {
    include?: Array<{id: string, label: string}>,
    exclude?: Array<{id: string, label: string}>
  },
  profile_language?: string[],
  network_distance?: string[]   // e.g., ["FIRST", "SECOND", "THIRD_PLUS"]
}
```

#### Current Company & Role
```typescript
{
  company?: {
    include?: Array<{id: string, label: string}>,
    exclude?: Array<{id: string, label: string}>
  },
  company_headcount?: string[],         // e.g., ["B", "C", "D"] (size ranges)
  company_type?: string[],              // e.g., ["PUBLIC", "PRIVATE"]
  company_location?: {
    include?: Array<{id: string, label: string}>,
    exclude?: Array<{id: string, label: string}>
  },
  tenure?: string[],                    // e.g., ["1", "2", "3-5", "6-10"]
  tenure_at_company?: string[],
  function?: {
    include?: Array<{id: string, label: string}>,
    exclude?: Array<{id: string, label: string}>
  },
  role?: {
    include?: Array<{id: string, label: string}>,
    exclude?: Array<{id: string, label: string}>
  },
  tenure_at_role?: string[],
  seniority?: string[]                  // e.g., ["ENTRY", "SENIOR", "MANAGER"]
}
```

#### Past Experience
```typescript
{
  past_company?: {
    include?: Array<{id: string, label: string}>,
    exclude?: Array<{id: string, label: string}>
  },
  past_role?: {
    include?: Array<{id: string, label: string}>,
    exclude?: Array<{id: string, label: string}>
  }
}
```

#### Education & Professional Groups
```typescript
{
  school?: {
    include?: Array<{id: string, label: string}>,
    exclude?: Array<{id: string, label: string}>
  },
  industry?: {
    include?: Array<{id: string, label: string}>,
    exclude?: Array<{id: string, label: string}>
  },
  groups?: Array<{id: string, label: string}>  // LinkedIn groups (note: simple array, not include/exclude)
}
```

#### Engagement & Activity
```typescript
{
  changed_jobs?: string[],              // e.g., ["PAST_3_MONTHS", "PAST_6_MONTHS"]
  posted_on_linkedin?: string[],
  mentionned_in_news?: string[],        // Note: API has this typo
  following_your_company?: boolean,
  viewed_your_profile_recently?: boolean,
  messaged_recently?: boolean
}
```

#### Connections & Relationships
```typescript
{
  connection_of?: Array<{id: string, label: string}>,  // Connection of specific people
  past_colleague?: string[],            // Past colleague of you
  shared_experiences?: string[]
}
```

#### Sales Navigator Lists & Personas
```typescript
{
  account_lists?: {
    include?: Array<{id: string, label: string}>,
    exclude?: Array<{id: string, label: string}>
  },
  lead_lists?: {
    include?: Array<{id: string, label: string}>,
    exclude?: Array<{id: string, label: string}>
  },
  persona?: Array<{id: string, label: string}>,
  include_saved_leads?: boolean,
  include_saved_accounts?: boolean
}
```

#### Pagination
```typescript
{
  cursor?: string  // For paginated results (pass cursor from previous response)
}
```

### Data Transformation (Important!)

**The backend automatically transforms `paramObj` arrays to ID arrays:**

When you send:
```javascript
{
  company: {
    include: [{id: "12345", label: "Google"}, {id: "67890", label: "Meta"}],
    exclude: [{id: "11111", label: "Amazon"}]
  }
}
```

The backend transforms it to:
```javascript
{
  company: {
    include: ["12345", "67890"],
    exclude: ["11111"]
  }
}
```

**This transformation applies to:**
- `location` (include/exclude)
- `industry` (include/exclude)
- `company` (include/exclude)
- `school` (include/exclude)
- `company_location` (include/exclude)
- `past_company` (include/exclude)
- `function` (include/exclude)
- `role` (include/exclude)
- `past_role` (include/exclude)
- `account_lists` (include/exclude)
- `lead_lists` (include/exclude)

**Simple ID array transformations:**
- `groups` → `["id1", "id2"]`
- `connection_of` → `["id1", "id2"]`
- `persona` → `["id1", "id2"]`

## Response Format

The server will emit `sn_people_search_response` events with different status values:

### 1. Searching Status

Sent immediately upon receiving the request:

```javascript
{
  uuid: "your-request-uuid",
  status: "searching"
}
```

### 2. Results Status

Sent when search completes successfully:

```javascript
{
  uuid: "your-request-uuid",
  status: "results",
  data: {
    results: [
      {
        // LinkedIn profile object from Sales Navigator API
        // Fields vary but typically include:
        id: string,
        firstName: string,
        lastName: string,
        headline: string,
        profileUrl: string,
        // ... additional profile fields
      }
    ],
    cursor: string | null,  // Use this for pagination (next page)
    count: number          // Number of results in this response
  }
}
```

### 3. Error Status

Sent if any error occurs:

```javascript
{
  uuid: "your-request-uuid",
  status: "error",
  message: string  // Error description
}
```

## Error Cases

The API will return error status in these scenarios:

1. **Missing Required Fields:**
   - `uuid`, `workspaceId`, `userId`, or `searchParams` not provided

2. **Authentication Issues:**
   - No LinkedIn account associated with authenticated user
   - Invalid JWT token

3. **Authorization Issues:**
   - User doesn't have access to specified workspace

4. **API Limits:**
   - Daily, weekly, or monthly LinkedIn API limits exceeded

5. **Task Processing Errors:**
   - Worker unavailable
   - Task posting failed
   - LinkedIn API errors

## Example Usage

### Basic Search

```javascript
// Connect to WebSocket with authentication
const socket = io('https://your-server.com', {
  auth: {
    token: 'your-jwt-token'
  }
});

// Listen for responses
socket.on('sn_people_search_response', (response) => {
  if (response.status === 'searching') {
    console.log('Search in progress...');
  } else if (response.status === 'results') {
    console.log(`Found ${response.data.count} results`);
    console.log('Results:', response.data.results);
    
    // If there's a cursor, you can fetch more results
    if (response.data.cursor) {
      console.log('More results available, cursor:', response.data.cursor);
    }
  } else if (response.status === 'error') {
    console.error('Search failed:', response.message);
  }
});

// Perform search
socket.emit('sn_people_search', {
  uuid: crypto.randomUUID(),
  workspaceId: 'workspace_cuid_here',
  userId: 'user_cuid_here',
  searchParams: {
    name: 'Software Engineers at Tech Companies',
    keywords: 'software engineer',
    company: {
      include: [
        {id: '1441', label: 'Google'},
        {id: '1035', label: 'Microsoft'}
      ]
    },
    role: {
      include: [
        {id: '8', label: 'Engineering'}
      ]
    },
    location: {
      include: [
        {id: '103644278', label: 'United States'}
      ]
    },
    seniority: ['MANAGER', 'DIRECTOR']
  }
});
```

### Pagination Example

```javascript
let allResults = [];
let currentCursor = null;

function fetchNextPage() {
  socket.emit('sn_people_search', {
    uuid: crypto.randomUUID(),
    workspaceId: 'workspace_cuid_here',
    userId: 'user_cuid_here',
    searchParams: {
      name: 'My Search',
      keywords: 'product manager',
      cursor: currentCursor  // Include cursor for next page
    }
  });
}

socket.on('sn_people_search_response', (response) => {
  if (response.status === 'results') {
    allResults = [...allResults, ...response.data.results];
    
    if (response.data.cursor) {
      currentCursor = response.data.cursor;
      // Automatically fetch next page
      fetchNextPage();
    } else {
      console.log(`All results fetched. Total: ${allResults.length}`);
    }
  }
});

// Start fetching
fetchNextPage();
```

### Complex Filter Example

```javascript
socket.emit('sn_people_search', {
  uuid: crypto.randomUUID(),
  workspaceId: 'workspace_cuid_here',
  userId: 'user_cuid_here',
  searchParams: {
    name: 'VP of Sales - Enterprise Tech',
    seniority: ['VP'],
    function: {
      include: [{id: '20', label: 'Sales'}]
    },
    company_headcount: ['E'],  // 1001-5000 employees
    company_type: ['PUBLIC'],
    industry: {
      include: [
        {id: '4', label: 'Computer Software'},
        {id: '6', label: 'Information Technology and Services'}
      ]
    },
    location: {
      include: [
        {id: '103644278', label: 'United States'}
      ]
    },
    tenure_at_role: ['1'],  // At least 1 year in role
    changed_jobs: ['PAST_6_MONTHS'],
    network_distance: ['SECOND']
  }
});
```

## Best Practices

1. **Use Unique UUIDs:** Generate a unique `uuid` for each request to track responses
2. **Handle All Status Types:** Always handle 'searching', 'results', and 'error' statuses
3. **Implement Pagination:** Use the `cursor` field to fetch all results for large searches
4. **Rate Limiting:** Be aware of LinkedIn API rate limits (handled server-side)
5. **Provide Labels:** Include both `id` and `label` for all paramObj arrays for better UX
6. **Save Searches:** Use meaningful `name` values to help users identify searches
7. **Error Handling:** Display user-friendly error messages based on status

## API Limits

The backend checks API limits before executing searches:
- **Daily Limit:** Configurable per account
- **Weekly Limit:** Configurable per account
- **Monthly Limit:** Configurable per account

When limits are exceeded, you'll receive an error response with appropriate messaging.

## LinkedIn Profile Response Fields

The `results` array contains LinkedIn profile objects from Sales Navigator. Common fields include:

```typescript
{
  id: string,
  firstName: string,
  lastName: string,
  headline: string,
  profileUrl: string,
  location?: string,
  company?: {
    name: string,
    id: string
  },
  title?: string,
  // Additional fields vary based on Sales Navigator API response
}
```

**Note:** The exact structure of profile objects depends on the LinkedIn Sales Navigator API response and may vary.

## Troubleshooting

### No Results Returned
- Check that search criteria aren't too restrictive
- Verify the IDs used for companies, locations, etc. are valid LinkedIn entity IDs
- Check server logs for API errors

### Authentication Errors
- Ensure JWT token is valid and not expired
- Verify the user has a LinkedIn account linked
- Check that workspace access is properly configured

### Timeout or No Response
- The search may be processing (wait for status updates)
- Check network connectivity
- Verify WebSocket connection is active

## Related Documentation

- [WebSocket API Reference](../WEBSOCKET_API_REFERENCE.md)
- [API Limits Implementation](../MONTHLY_API_LIMITS_IMPLEMENTATION.md)
- [Worker Classes Architecture](./README.md)
