# Content Coach - Proposed Prisma Schema Additions

When the Content Coach beta is promoted to production, the following models should be added to the main Prisma schema (`mimosa_next_v10/prisma/schema.prisma`).

During beta, engagement tracking lives in the worker's local SQLite database (see `queries.js`). These Prisma models are the production-ready equivalents.

---

## New Models

### ContentCoachProfile (extends VoiceContext)

The existing `VoiceContext` model stores text samples and style summary. For Content Coach, we need additional fields:

```prisma
// Add these fields to the existing VoiceContext model:
// backgroundSummary  String?  @db.Text   -- LLM-generated professional background summary
// role               String?              -- User's profession/role description
// targetAudience     String?  @db.Text   -- Target audience description
// goals              String?  @db.Text   -- Professional goals
// achievements       String?  @db.Text   -- Key achievements
// articleSample      String?  @db.Text   -- Blog/article writing sample
// conversationSample String?  @db.Text   -- Conversation style sample
```

### ContentCoachCampaign

```prisma
model ContentCoachCampaign {
  id                  String       @id @default(cuid())
  mediaAccount        MediaAccount @relation(fields: [mediaAccountId], references: [id], onDelete: Cascade)
  mediaAccountId      String
  name                String
  audienceDescription String       @db.Text
  campaignGoal        String       @db.Text
  searchFormId        String?      // FK to SNPeopleSearch used for targeting
  status              String       @default("active") // active, paused, completed
  createdAt           DateTime     @default(now())
  updatedAt           DateTime     @updatedAt
  engagements         ContentCoachEngagement[]

  @@map("content_coach_campaigns")
}
```

### ContentCoachEngagement

```prisma
model ContentCoachEngagement {
  id                String                @id @default(cuid())
  campaign          ContentCoachCampaign  @relation(fields: [campaignId], references: [id], onDelete: Cascade)
  campaignId        String
  mediaAccountId    String
  profileId         String                // LinkedIn profile provider_id
  profileName       String?
  postId            String                // LinkedIn post ID
  postContent       String?               @db.Text
  commentText       String                @db.Text
  status            String                @default("commented")
  lastReplyText     String?               @db.Text
  lastReplyAuthor   String?
  recommendedAction String?
  lastCheckedAt     DateTime?
  createdAt         DateTime              @default(now())
  updatedAt         DateTime              @updatedAt

  @@index([campaignId])
  @@index([mediaAccountId, status])
  @@index([mediaAccountId, profileId])
  @@map("content_coach_engagements")
}
```

---

## New API Limit Labels

Add these rows to `ApiLimitsAndUsage` for each media account when Content Coach is enabled:

| apiLabel | limit_day | limit_week | limit_month | delay_min | delay_max | Notes |
|---|---|---|---|---|---|---|
| `CONTENT_COACH_POST_SEARCH` | 50 | 200 | 600 | 30000 | 90000 | Post search API calls |
| `CONTENT_COACH_COMMENT` | 10 | 40 | 120 | 60000 | 180000 | Comments posted per day |
| `CONTENT_COACH_MONITOR` | 100 | 500 | 1500 | 15000 | 45000 | Reply monitoring checks |

---

## MediaAccount Relation Addition

```prisma
// Add to MediaAccount model:
// contentCoachCampaigns ContentCoachCampaign[]
```

---

## Migration Notes

1. **VoiceContext fields**: Use `ALTER TABLE` to add nullable columns — no data migration needed
2. **New tables**: Standard `prisma migrate dev` will create them
3. **API limits seeding**: Create a seed script or add to the existing media account initialization flow
4. **SQLite → PostgreSQL migration**: When moving from beta to production, write a one-time migration script that reads engagement data from each worker's SQLite and bulk-inserts into PostgreSQL
