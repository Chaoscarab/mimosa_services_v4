/**
 * Content Coach Database Queries
 * 
 * SQL query builders for the worker's local SQLite database.
 * These queries manage engagement tracking, cursor state, and campaign data
 * that lives in the worker's local SQLite instance (not the main PostgreSQL DB).
 * 
 * The PostgreSQL schema additions (Prisma models) are documented in
 * schema_reference.md and would be added to the main Prisma schema when
 * the beta feature is promoted to production.
 * 
 * SQLite tables are created lazily when the Content Coach feature is first used.
 */

/**
 * Create the Content Coach SQLite tables if they don't exist.
 * Called during worker initialization when Content Coach is enabled.
 * 
 * @param {Object} db - better-sqlite3 database instance
 */
function initContentCoachTables(db) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS content_coach_engagements (
            id TEXT PRIMARY KEY,
            mediaAccountId TEXT NOT NULL,
            campaignId TEXT,
            profileId TEXT NOT NULL,
            profileName TEXT,
            postId TEXT NOT NULL,
            postContent TEXT,
            commentText TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'commented',
            lastReplyText TEXT,
            lastReplyAuthor TEXT,
            recommendedAction TEXT,
            lastCheckedAt TEXT,
            createdAt TEXT NOT NULL,
            updatedAt TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_cc_engagements_media 
            ON content_coach_engagements(mediaAccountId);
        CREATE INDEX IF NOT EXISTS idx_cc_engagements_status 
            ON content_coach_engagements(mediaAccountId, status);
        CREATE INDEX IF NOT EXISTS idx_cc_engagements_profile 
            ON content_coach_engagements(mediaAccountId, profileId);

        CREATE TABLE IF NOT EXISTS content_coach_cursors (
            campaignId TEXT PRIMARY KEY,
            profileCursor TEXT,
            postCursor TEXT,
            currentProfileId TEXT,
            updatedAt TEXT
        );

        CREATE TABLE IF NOT EXISTS content_coach_comments (
            id TEXT PRIMARY KEY,
            mediaAccountId TEXT NOT NULL,
            commentText TEXT NOT NULL,
            postId TEXT NOT NULL,
            createdAt TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_cc_comments_media 
            ON content_coach_comments(mediaAccountId, createdAt);
    `);
}

/**
 * Track a new engagement (comment posted on a post)
 * @param {Object} db - better-sqlite3 database instance
 * @param {Object} engagement
 */
function trackEngagement(db, engagement) {
    const id = engagement.id || `eng-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    const stmt = db.prepare(`
        INSERT INTO content_coach_engagements 
        (id, mediaAccountId, campaignId, profileId, profileName, postId, postContent, commentText, status, createdAt, updatedAt)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    stmt.run(
        id,
        engagement.mediaAccountId,
        engagement.campaignId || null,
        engagement.profileId,
        engagement.profileName || null,
        engagement.postId,
        engagement.postContent || null,
        engagement.commentText,
        engagement.status || 'commented',
        engagement.createdAt || new Date().toISOString(),
        new Date().toISOString()
    );
    return id;
}

/**
 * Update the status and metadata of an engagement
 * @param {Object} db
 * @param {string} engagementId
 * @param {Object} updates - { status, lastReplyText, lastReplyAuthor, recommendedAction, lastCheckedAt, updatedAt }
 */
function updateEngagementStatus(db, engagementId, updates) {
    const allowedFields = [
        'status', 'lastReplyText', 'lastReplyAuthor',
        'recommendedAction', 'lastCheckedAt', 'lastMessageText', 'updatedAt'
    ];

    const fields = [];
    const values = [];

    for (const [key, value] of Object.entries(updates)) {
        if (!allowedFields.includes(key)) continue;
        fields.push(`${key} = ?`);
        values.push(value);
    }

    if (!updates.updatedAt) {
        fields.push('updatedAt = ?');
        values.push(new Date().toISOString());
    }

    if (fields.length === 0) return;

    values.push(engagementId);

    const stmt = db.prepare(`
        UPDATE content_coach_engagements 
        SET ${fields.join(', ')}
        WHERE id = ?
    `);
    stmt.run(...values);
}

/**
 * Get all active engagements for a media account (not expired/disengaged)
 * @param {Object} db
 * @param {string} mediaAccountId
 * @returns {Array}
 */
function getActiveEngagements(db, mediaAccountId) {
    const stmt = db.prepare(`
        SELECT * FROM content_coach_engagements
        WHERE mediaAccountId = ? 
        AND status NOT IN ('expired', 'disengaged', 'video_scheduled')
        ORDER BY createdAt DESC
    `);
    return stmt.all(mediaAccountId);
}

/**
 * Get engagements by profile (check if already engaged)
 * @param {Object} db
 * @param {string} mediaAccountId
 * @param {string} profileId
 * @returns {Array}
 */
function getEngagementsByProfile(db, mediaAccountId, profileId) {
    const stmt = db.prepare(`
        SELECT * FROM content_coach_engagements
        WHERE mediaAccountId = ? AND profileId = ?
        ORDER BY createdAt DESC
    `);
    return stmt.all(mediaAccountId, profileId);
}

/**
 * Get recent comments for deduplication
 * @param {Object} db
 * @param {string} mediaAccountId
 * @param {number} limit
 * @returns {Array<{comment_text: string}>}
 */
function getRecentComments(db, mediaAccountId, limit = 5) {
    const stmt = db.prepare(`
        SELECT commentText as comment_text FROM content_coach_comments
        WHERE mediaAccountId = ?
        ORDER BY createdAt DESC
        LIMIT ?
    `);
    return stmt.all(mediaAccountId, limit);
}

/**
 * Save a posted comment for future deduplication
 * @param {Object} db
 * @param {string} mediaAccountId
 * @param {string} commentText
 * @param {string} postId
 */
function saveComment(db, mediaAccountId, commentText, postId) {
    const id = `cmt-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    const stmt = db.prepare(`
        INSERT INTO content_coach_comments (id, mediaAccountId, commentText, postId, createdAt)
        VALUES (?, ?, ?, ?, ?)
    `);
    stmt.run(id, mediaAccountId, commentText, postId, new Date().toISOString());
}

/**
 * Get campaign cursors
 * @param {Object} db
 * @param {string} campaignId
 * @returns {Object|undefined}
 */
function getCampaignCursors(db, campaignId) {
    const stmt = db.prepare('SELECT * FROM content_coach_cursors WHERE campaignId = ?');
    return stmt.get(campaignId);
}

/**
 * Update a specific cursor for a campaign
 * @param {Object} db
 * @param {string} campaignId
 * @param {string} cursorField - 'profileCursor' | 'postCursor' | 'currentProfileId'
 * @param {string|null} value
 */
function updateCampaignCursor(db, campaignId, cursorField, value) {
    const allowedFields = ['profileCursor', 'postCursor', 'currentProfileId'];
    if (!allowedFields.includes(cursorField)) {
        throw new Error(`Invalid cursor field: ${cursorField}`);
    }

    // Upsert: insert or update
    const existing = getCampaignCursors(db, campaignId);
    if (existing) {
        const stmt = db.prepare(`
            UPDATE content_coach_cursors 
            SET ${cursorField} = ?, updatedAt = ?
            WHERE campaignId = ?
        `);
        stmt.run(value, new Date().toISOString(), campaignId);
    } else {
        const stmt = db.prepare(`
            INSERT INTO content_coach_cursors (campaignId, ${cursorField}, updatedAt)
            VALUES (?, ?, ?)
        `);
        stmt.run(campaignId, value, new Date().toISOString());
    }
}

module.exports = {
    initContentCoachTables,
    trackEngagement,
    updateEngagementStatus,
    getActiveEngagements,
    getEngagementsByProfile,
    getRecentComments,
    saveComment,
    getCampaignCursors,
    updateCampaignCursor
};
