const getPosts = (id) => {
    const query = {
                    text: `SELECT id, text, "asOrganization", "externalLink", "postDate", timezone FROM "scheduled_posts" WHERE "mediaAccountId" = $1 AND DATE("postDate" AT TIME ZONE COALESCE(timezone, 'UTC')) <= DATE(NOW() AT TIME ZONE COALESCE(timezone, 'UTC')) AND "posted" IS NULL LIMIT 1;`,
                    values: [id]
                };
    return query;
}

// Broader query for the daily scheduling pass.
// Fetches all unposted posts whose postDate (UTC) is within the next 24 hours
// or is already past due.  The time-bound watch system handles precise execution.
const getPostsForScheduling = (id) => {
    const query = {
        text: `SELECT id, text, "asOrganization", "externalLink", "postDate", timezone
               FROM "scheduled_posts"
               WHERE "mediaAccountId" = $1
                 AND "postDate" <= NOW() + INTERVAL '24 hours'
                 AND "posted" IS NULL
               ORDER BY "postDate" ASC;`,
        values: [id]
    };
    return query;
}

const getActiveInviteSequence = (id) => {
    const query = {
                    text: `SELECT id, "peopleSearchId", "connectionMessageId" FROM "cpeoplesearch_connectionmessage" WHERE "mediaAccountId" = $1 AND ("scheduledDate" IS NULL OR DATE("scheduledDate") <= CURRENT_DATE) AND "isActive" = TRUE AND "isCompleted" = FALSE;`,
                    values: [id]
                };
    return query;
}

const getActiveSNInviteSequence = (id) => {
    const query = {
                    text: `SELECT id, "peopleSearchId", "connectionMessageId", "connectionMessageBId", "useMessageB" FROM "snpeoplesearch_connectionmessage" WHERE "mediaAccountId" = $1 AND ("scheduledDate" IS NULL OR DATE("scheduledDate") <= CURRENT_DATE) AND "isActive" = TRUE AND "isCompleted" = FALSE;`,
                    values: [id]
                };
    return query;
}

const getActiveSNLLMInviteSequence = (id) => {
    const query = {
                    text: `SELECT id, "peopleSearchId" FROM "snpeoplesearch_llmoutreach" WHERE "mediaAccountId" = $1 AND ("scheduledDate" IS NULL OR DATE("scheduledDate") <= CURRENT_DATE) AND "isActive" = TRUE AND "isCompleted" = FALSE;`,
                    values: [id]
                };
    return query;
}

const getActiveClassicLLMInviteSequence = (id) => {
    const query = {
                    text: `SELECT id, "peopleSearchId" FROM "cpeoplesearch_llmoutreach" WHERE "mediaAccountId" = $1 AND ("scheduledDate" IS NULL OR DATE("scheduledDate") <= CURRENT_DATE) AND "isActive" = TRUE AND "isCompleted" = FALSE;`,
                    values: [id]
                };
    return query;
}

const weekStartAPiReset = (mediaAccountId) => {
    const query = {
        text: `UPDATE "ApiLimitsAndUsage" SET "calls_made_week" = 0, "updatedAt" = CURRENT_TIMESTAMP WHERE "mediaAccountId" = $1;`,
        values: [mediaAccountId]
    }
    return query
}

const dayStartApiReset = (mediaAccountId) => {
    const query = {
        text: `UPDATE "ApiLimitsAndUsage" SET "calls_made_day" = 0 WHERE "mediaAccountId" = $1;`,
        values: [mediaAccountId]
    }
    return query
}

const monthStartApiReset = (mediaAccountId) => {
    const query = {
        text: `UPDATE "ApiLimitsAndUsage" SET "calls_made_month" = 0, "updatedAt" = CURRENT_TIMESTAMP WHERE "mediaAccountId" = $1;`,
        values: [mediaAccountId]
    }
    return query
}

const getNotificationsByWorkerId = (workerId) => {
    const query = {
        text: `SELECT id, "worker_id", "created_at", "updated_at", message, type FROM "notifications" WHERE "worker_id" = $1 ORDER BY "updated_at" DESC;`,
        values: [workerId]
    };
    return query;
}

const getNotificationsByWorkerIdAndType = (workerId, type) => {
    const query = {
        text: `SELECT id, "worker_id", "created_at", "updated_at", message, type FROM "notifications" WHERE "worker_id" = $1 AND type = $2 ORDER BY "updated_at" DESC;`,
        values: [workerId, type]
    };
    return query;
}

const getOldestNotificationByWorkerIdAndType = (workerId, type) => {
    const query = {
        text: `SELECT id FROM "notifications" WHERE "worker_id" = $1 AND type = $2 ORDER BY "updated_at" ASC LIMIT 1;`,
        values: [workerId, type]
    };
    return query;
}

const countNotificationsByWorkerIdAndType = (workerId, type) => {
    const query = {
        text: `SELECT COUNT(*) as count FROM "notifications" WHERE "worker_id" = $1 AND type = $2;`,
        values: [workerId, type]
    };
    return query;
}


module.exports = { 
    getPosts,
    getPostsForScheduling,
    getActiveInviteSequence, 
    getActiveSNInviteSequence, 
    getActiveSNLLMInviteSequence,
    getActiveClassicLLMInviteSequence,
    weekStartAPiReset, 
    dayStartApiReset, 
    monthStartApiReset,
    getNotificationsByWorkerId,
    getNotificationsByWorkerIdAndType,
    getOldestNotificationByWorkerIdAndType,
    countNotificationsByWorkerIdAndType
}