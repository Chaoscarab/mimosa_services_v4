# Mimosa: Multi-Account Conversation Infrastructure

Mimosa enables a user-owned bot to communicate with leads on external platforms (LinkedIn, Twitter, etc.) while preserving strict conversation boundaries and reliable context.

## Goals

- Keep conversation history isolated across:
  - workspaces (tenants)
  - connected accounts
  - leads
  - platforms
- Preserve context quality over long-running threads
- Provide auditability and replay for compliance/debugging
- Support mobile-safe account connection flows

---

## Core Architecture

### 1) Source of truth: relational DB (recommended: Postgres)

Use Postgres for all queryable, mutable state:

- `workspaces`
- `accounts` (connected external identities)
- `leads`
- `conversations`
- `messages`
- `conversation_state` (rolling summary + metadata)

**Tenant boundary rule:** every table includes `workspace_id`.

**Conversation uniqueness key:**
`workspace_id + platform + account_id + lead_id`

This prevents context leakage across accounts/leads/workspaces.

### 2) S3 for archive (not primary state)

Store immutable event snapshots/transcripts as JSONL:

`workspace={id}/platform={platform}/account={id}/lead={id}/conversation={id}/yyyy/mm/dd/events.jsonl`

Use S3 for:
- audit trail
- replay/recovery
- compliance retention

### 3) Async processing

Inbound/outbound flow:

1. Webhook/API receives event
2. Event pushed to queue (SQS)
3. Worker consumes event (idempotent)
4. Worker writes message to DB
5. Worker builds context + calls LLM
6. Response is sent to external platform
7. Final artifacts persisted to DB + S3

---

## Context Preservation Strategy

For each bot turn, load:

1. Recent message window (e.g., last 20–50 messages)
2. `conversation_state.summary` (rolling summary)
3. lead/account/workspace metadata:
   - tone/persona
   - campaign goal
   - restrictions/guardrails

After each turn:

- append new message(s)
- update rolling summary
- store embeddings for retrieval (`conversation_id` scoped first, optional `lead_id` scoped second)

---

## Isolation & Safety Rules

- Never query messages without `workspace_id` + `conversation_id` filters.
- Use idempotency keys to prevent duplicate sends.
- Store prompt/response/tool-call logs for traceability.
- Add escalation/handoff flags for risky intents.
- Keep permission checks at API boundary and worker boundary.

---

## App Integration Note (current workspace context)

The UI currently uses `useSelectedWorkspace()` in `WorkspaceConnectAccountButton.tsx`, and passes `workspaceId` when creating hosted auth sessions.

This is correct and should remain mandatory for all account connection and message routing paths.  
All server endpoints should validate that the authenticated user can access that `workspaceId`.

---

## Minimal Schema (conceptual)

- **workspaces**: `id`, `name`, `owner_id`
- **accounts**: `id`, `workspace_id`, `platform`, `external_account_id`, `status`
- **leads**: `id`, `workspace_id`, `external_lead_id`, `profile`
- **conversations**: `id`, `workspace_id`, `account_id`, `lead_id`, `platform`, `status`
- **messages**: `id`, `workspace_id`, `conversation_id`, `direction`, `content`, `ts`, `provider_message_id`
- **conversation_state**: `conversation_id`, `workspace_id`, `summary`, `last_intent`, `next_action`

---

## Why not plain text files only?

Using only text files in S3 makes it hard to:

- quickly fetch context windows
- enforce tenant-safe querying
- dedupe retries
- run analytics/moderation at scale

**Recommended pattern:** Postgres + Queue + S3 Archive.

---

## Next Implementation Steps

1. Add DB schema and unique indexes for conversation scoping
2. Add message ingest worker with idempotency
3. Add rolling summarization job
4. Add S3 archival writer
5. Add audit and guardrail tables
6. Add integration tests for cross-tenant isolation