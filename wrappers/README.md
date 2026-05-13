# Comment Generation Wrappers

These three files form a two-step pipeline for generating LinkedIn comments on posts. They use the Anthropic SDK (Claude) to produce human-like comments that add genuine value to conversations.
Both comment generators now include an internal refinement loop:

1. Generate comment draft
2. Critique draft quality with a reviewer prompt
3. Apply reviewer prompt adjustments
4. Retry up to `maxRefinementRounds` and return the best draft

## Flow

```
Post Content
    │
    ▼
researchFinder.js          (Step 1 — find supporting research)
    │
    ▼
commentGenerator.js        (Step 2 — generate the comment using research context)
  or
testCommentGenerator.js    (Step 2 — same thing, but for the UI preview)
    │
    ▼
bannedPhraseFilter         (Post-processing — catches AI-sounding language)
    │
    ▼
Final Comment
```

## Files

### researchFinder.js

Finds a real peer-reviewed study or data point that **supports** the post's main claim. The LLM draws on its training data to surface a relevant finding. Output is structured as:

- `POST CLAIM` — what the post is asserting
- `SUPPORTING RESEARCH` — the specific study/finding
- `WHY IT MATTERS` — how it strengthens the post's argument
- `KEY FACT` — a single fact a commenter could casually mention

Returns `NO_CONFLICT` if no credible research exists. The research is used internally — the generated comment never cites the source directly.

**Function:** `findConflictingResearch(client, postContent, logger)`

**Returns:** `{ success, research?, error? }`

### commentGenerator.js

The production comment generator used by automated engagement jobs. Calls `findConflictingResearch` first, then generates a comment that weaves in the supporting evidence naturally.

**Inputs:**
- `client` — Anthropic SDK client
- `postContent` — the LinkedIn post text
- `postAuthor` — `{ name, headline }`
- `backgroundSummary` — the user's professional background
- `campaignGoal` — what the campaign is trying to achieve
- `engagementAngle` — approach strategy (from `postAnalyzer`)
- `previousComments` — array of prior comments to avoid repetition
- `logger`

**Function:** `generateEngagementComment(client, postContent, postAuthor, backgroundSummary, campaignGoal, engagementAngle, previousComments, logger)`

**Returns:** `{ success, comment?, error? }`

**Options:** `{ allowStories?: boolean, maxRefinementRounds?: number }`

### testCommentGenerator.js

Same two-step flow as `commentGenerator.js` but used by the "Test Comment Generation" UI to preview comment quality before enabling automation. Slightly simpler interface (no campaign goal or previous comments).

**Function:** `generateTestComment(client, postContent, postAuthor, backgroundSummary, intent, logger, options?)`

**Returns:** `{ success, comment?, error? }`

**Options:** `{ allowStories?: boolean, maxRefinementRounds?: number }`

## Dependencies

Both comment generators depend on:
- `researchFinder.js` — called internally as step 1
- `bannedPhraseFilter.js` — wraps the output to catch AI-tell phrases, author name usage, dashes, and condescending tone (not included in this folder, lives at `worker_classes/utilities/llm/bannedPhraseFilter.js`)

## Key Prompt Rules

- Comments never open by affirming or restating the post
- No specific percentages or exact numbers — uses vague natural terms
- No AI-tell phrases ("spot on", "this resonates", "fascinating", etc.)
- No dashes connecting thoughts
- Simple vocabulary (6th-8th grade reading level)
- Never uses the author's name
- Varies length (1-4 sentences, leans short)
- Research is presented as personal knowledge, never cited
