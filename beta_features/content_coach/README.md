# Content Coach - Beta Feature

## Infrastructure Requirements

### Overview
Content Coach is an AI-powered LinkedIn engagement automation system that creates a brand voice profile, identifies target audiences, and autonomously engages with relevant LinkedIn content using the user's authentic voice.

---

### Phase 1: Brand Profile (Voice Wrapper Generation)
**Purpose**: Generate an LLM prompt wrapper that provides context to imitate the user's voice with believable, human-like responses.

**Two field categories:**
1. **Professional Information** — background, goals, achievements (provides informational context for answering questions about the user)
2. **Writing Samples** — 3 LinkedIn posts, 1 blog/article, conversation examples (provides voice/style context for mimicking the user's writing)

**Output**: AI-generated style summary stored in DB alongside raw inputs.

**Database**: Extends existing `VoiceContext` model or new `BrandProfile` model  
**LLM Module**: `profileAnalyzer.js`

---

### Phase 2: Target Audience & Campaign Setup
**Purpose**: Use LLM to recommend Sales Navigator search parameters based on natural-language audience description.

**Flow:**
1. User describes target audience + campaign goal (free text)
2. SN search Zod schema + purpose wrapper → LLM
3. LLM returns recommended search form
4. User previews, edits, retrieves sample results
5. User confirms → form saved to DB

**Database**: New `EngagementCampaign` model linking audience description, search form, and campaign goal  
**LLM Module**: `searchRecommender.js`

---

### Phase 3: Automated Engagement Campaign (Worker)
**Purpose**: Worker autonomously searches, filters, engages with posts, and manages dual cursors.

**Pipeline per iteration:**
1. Worker performs SN people search (existing API)
2. Search results → LLM filters for target audience relevance → `profileFilter.js`
3. For each relevant profile → search their posts via Unipile → `searchPosts.js`
4. Posts list → LLM selects best engagement targets → `postAnalyzer.js`
5. For each selected post → LLM generates comment in user's voice, subtly steering toward campaign goal → `commentGenerator.js`
6. Worker posts comment via Unipile → `sendComment.js`
7. Optional: add reaction → `addReaction.js`
8. Dual cursor management (current search cursor + next cursor)

**Unipile APIs:**
- `POST /api/v1/linkedin/search` (people, existing)
- `POST /api/v1/linkedin/search` (posts, category: "posts") 
- `POST /api/v1/posts/{post_id}/comments`
- `POST /api/v1/posts/{post_id}/reactions`

**Database**: Track engaged profiles, comments posted, cursor states  
**Job Handler**: `engagementCampaign.js`, `commentOnPost.js`

---

### Phase 4: Follow-Up & Conversation Pipeline
**Purpose**: Monitor engagement responses, escalate positive interactions to connection requests, and steer conversations toward video calls.

**Flow:**
1. Monitor for replies to our comments (polling via Unipile or webhook)
2. Reply → LLM sentiment analysis → `sentimentAnalyzer.js`
3. If positive → send connection request (existing API)
4. If connection accepted → LLM generates follow-up message using full context (brand profile, voice summary, commented post, our comment, their response) → `conversationManager.js`
5. Goal: steer to in-person video call
6. Generate interaction summary for client before the call

**Unipile APIs:**
- Comment replies polling
- Send connection request (existing)
- Send message (existing)

**Database**: Engagement log, conversation state, interaction summaries  
**Job Handler**: `monitorEngagement.js`, `followUpConnection.js`

---

### Module Directory Structure
```
beta_features/content_coach/
├── README.md
├── taskExecutors/              # mirrors worker_classes/taskExecutors/
│   ├── index.js
│   ├── engagementCampaignExecutor.js
│   ├── commentOnPostExecutor.js
│   ├── monitorEngagementExecutor.js
│   └── followUpConnectionExecutor.js
├── jobHandlers/                # mirrors worker_classes/utilities/jobHandlers/
│   ├── engagementCampaign.js
│   ├── commentOnPost.js
│   ├── monitorEngagement.js
│   ├── followUpConnection.js
│   └── jobUtilities/
│       ├── cursorManager.js
│       └── engagementTracker.js
├── llm/                        # mirrors worker_classes/utilities/llm/
│   ├── index.js
│   ├── profileAnalyzer.js
│   ├── searchRecommender.js
│   ├── profileFilter.js
│   ├── postAnalyzer.js
│   ├── commentGenerator.js
│   ├── sentimentAnalyzer.js
│   └── conversationManager.js
├── fetch_requests/             # mirrors worker_classes/utilities/fetch_requests/
│   ├── searchPosts.js
│   ├── sendComment.js
│   ├── addReaction.js
│   └── getCommentReplies.js
└── database/                   # mirrors utilities/database/
    ├── queries.js
    └── schema_reference.md
```
