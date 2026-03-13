/**
 * Engagement Tracker - Track Engaged Profiles & Comments
 * 
 * Maintains a local record of all engagement activity to:
 * - Avoid commenting on the same profile twice
 * - Track which comments need reply monitoring
 * - Record sentiment analysis results
 * - Provide data for interaction summaries
 * 
 * Works with the SQLite helper methods on the processor instance.
 * This module provides the data shapes and query builders.
 */

/**
 * Engagement record shape for SQLite storage
 * @typedef {Object} EngagementRecord
 * @property {string} id - Auto-generated UUID
 * @property {string} mediaAccountId - Owner media account
 * @property {string} campaignId - Campaign that created this
 * @property {string} profileId - LinkedIn profile ID of the lead
 * @property {string} profileName - Display name of the lead
 * @property {string} postId - LinkedIn post ID we commented on
 * @property {string} postContent - Text of the original post (truncated)
 * @property {string} commentText - Our comment text
 * @property {string} status - Current engagement status
 * @property {string} lastReplyText - Most recent reply from lead
 * @property {string} lastReplyAuthor - Who replied
 * @property {string} recommendedAction - LLM's recommended next action
 * @property {string} createdAt - ISO timestamp
 * @property {string} updatedAt - ISO timestamp
 */

/**
 * Valid engagement statuses (state machine)
 * 
 * commented → reply_positive_engaged → connection_requested → connection_accepted → follow_up_sent → video_scheduled
 * commented → reply_positive_neutral → wait_and_monitor
 * commented → reply_neutral → wait_and_monitor
 * commented → reply_negative → disengaged
 * commented → no_reply → expired
 */
const ENGAGEMENT_STATUSES = [
    'commented',                   // We posted a comment
    'reply_positive_engaged',      // Lead replied positively and engaged
    'reply_positive_neutral',      // Lead replied positively but passively
    'reply_neutral',               // Neutral reply
    'reply_negative',              // Negative reply
    'reply_off_topic',             // Off-topic reply
    'connection_requested',        // We sent a connection request
    'connection_accepted',         // They accepted
    'connection_rejected',         // They didn't accept (timeout/decline)
    'follow_up_sent',              // We sent a follow-up DM
    'in_conversation',             // Active DM conversation
    'video_scheduled',             // Video call arranged
    'disengaged',                  // We decided to stop engaging
    'no_reply',                    // No reply after monitoring period
    'expired'                      // Engagement aged out
];

/**
 * Check if we've already engaged with a profile in this campaign
 * 
 * @param {Object} sqlite - SQLite helper instance
 * @param {string} mediaAccountId
 * @param {string} profileId
 * @param {string} [campaignId] - Optional: check within specific campaign
 * @returns {Promise<boolean>}
 */
async function hasEngagedProfile(sqlite, mediaAccountId, profileId, campaignId) {
    const engagements = await sqlite.helpers.getEngagementsByProfile?.(mediaAccountId, profileId) || [];
    if (campaignId) {
        return engagements.some(e => e.campaignId === campaignId);
    }
    return engagements.length > 0;
}

/**
 * Get all engagements that need reply monitoring
 * Returns engagements with status 'commented' that are between 1 hour and 7 days old
 * 
 * @param {Object} sqlite - SQLite helper instance
 * @param {string} mediaAccountId
 * @returns {Promise<EngagementRecord[]>}
 */
async function getEngagementsNeedingMonitoring(sqlite, mediaAccountId) {
    const allActive = await sqlite.helpers.getActiveEngagements?.(mediaAccountId) || [];
    const now = Date.now();
    const ONE_HOUR = 60 * 60 * 1000;
    const SEVEN_DAYS = 7 * 24 * 60 * 60 * 1000;

    return allActive.filter(e => {
        if (e.status !== 'commented' && e.status !== 'reply_positive_neutral' && e.status !== 'reply_neutral') {
            return false;
        }
        const age = now - new Date(e.createdAt).getTime();
        return age >= ONE_HOUR && age <= SEVEN_DAYS;
    });
}

/**
 * Expire old engagements that never received a reply
 * 
 * @param {Object} sqlite - SQLite helper instance
 * @param {string} mediaAccountId
 * @param {number} [maxAgeDays=14] - Days after which to expire
 * @returns {Promise<number>} Number of engagements expired
 */
async function expireStaleEngagements(sqlite, mediaAccountId, maxAgeDays = 14) {
    const allActive = await sqlite.helpers.getActiveEngagements?.(mediaAccountId) || [];
    const now = Date.now();
    const maxAge = maxAgeDays * 24 * 60 * 60 * 1000;
    let expired = 0;

    for (const e of allActive) {
        if (e.status === 'commented' || e.status === 'no_reply') {
            const age = now - new Date(e.createdAt).getTime();
            if (age > maxAge) {
                if (sqlite.helpers.updateEngagementStatus) {
                    await sqlite.helpers.updateEngagementStatus(e.id, {
                        status: 'expired',
                        updatedAt: new Date().toISOString()
                    });
                }
                expired++;
            }
        }
    }

    return expired;
}

module.exports = {
    ENGAGEMENT_STATUSES,
    hasEngagedProfile,
    getEngagementsNeedingMonitoring,
    expireStaleEngagements
};
