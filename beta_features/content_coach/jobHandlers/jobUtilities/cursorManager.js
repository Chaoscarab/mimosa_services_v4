/**
 * Cursor Manager - Dual Cursor Management for Post Search Pagination
 * 
 * The engagement campaign needs TWO cursors:
 * 1. Profile cursor - Paginates through SN people search results
 * 2. Post cursor - Paginates through a specific profile's posts
 * 
 * When the post cursor is exhausted for one profile, we move to the
 * next profile. When the profile cursor is exhausted, we fetch a new
 * page of profiles from SN search.
 * 
 * Cursors are persisted in local SQLite so they survive worker restarts.
 */

class CursorManager {
    /**
     * @param {Object} sqlite - SQLite helper instance
     * @param {string} campaignId - Campaign identifier
     * @param {Object} logger
     */
    constructor(sqlite, campaignId, logger) {
        this.sqlite = sqlite;
        this.campaignId = campaignId;
        this.logger = logger;
    }

    /**
     * Get current cursors from SQLite
     * @returns {Promise<{profileCursor: string|null, postCursor: string|null, currentProfileId: string|null}>}
     */
    async getCursors() {
        try {
            const row = await this.sqlite.helpers.getCampaignCursors?.(this.campaignId);
            return {
                profileCursor: row?.profileCursor || null,
                postCursor: row?.postCursor || null,
                currentProfileId: row?.currentProfileId || null
            };
        } catch (error) {
            this.logger.error('Failed to get cursors', { campaignId: this.campaignId, error: error.message });
            return { profileCursor: null, postCursor: null, currentProfileId: null };
        }
    }

    /**
     * Update the profile search cursor (SN people search pagination)
     * @param {string|null} cursor - New cursor value, or null if exhausted
     */
    async updateProfileCursor(cursor) {
        try {
            if (this.sqlite.helpers.updateCampaignCursor) {
                await this.sqlite.helpers.updateCampaignCursor(this.campaignId, 'profileCursor', cursor);
            }
            this.logger.debug('Profile cursor updated', {
                campaignId: this.campaignId,
                hasCursor: !!cursor
            });
        } catch (error) {
            this.logger.error('Failed to update profile cursor', { error: error.message });
        }
    }

    /**
     * Update the post search cursor for the current profile
     * @param {string|null} cursor - New cursor value, or null if exhausted
     * @param {string} profileId - Profile being processed
     */
    async updatePostCursor(cursor, profileId) {
        try {
            if (this.sqlite.helpers.updateCampaignCursor) {
                await this.sqlite.helpers.updateCampaignCursor(this.campaignId, 'postCursor', cursor);
                await this.sqlite.helpers.updateCampaignCursor(this.campaignId, 'currentProfileId', profileId);
            }
            this.logger.debug('Post cursor updated', {
                campaignId: this.campaignId,
                profileId,
                hasCursor: !!cursor
            });
        } catch (error) {
            this.logger.error('Failed to update post cursor', { error: error.message });
        }
    }

    /**
     * Signal that the current profile's posts are exhausted.
     * Clears the post cursor so the next run processes a new profile.
     */
    async exhaustPostCursor() {
        await this.updatePostCursor(null, null);
        this.logger.info('Post cursor exhausted, will move to next profile', {
            campaignId: this.campaignId
        });
    }

    /**
     * Signal that all profiles in the current search page are exhausted.
     * Clears both cursors — the next run will fetch a new page of profiles.
     */
    async exhaustProfileCursor() {
        await this.updateProfileCursor(null);
        await this.exhaustPostCursor();
        this.logger.info('Profile cursor exhausted, will fetch new search page', {
            campaignId: this.campaignId
        });
    }

    /**
     * Reset all cursors for a campaign (e.g., when restarting)
     */
    async resetAll() {
        await this.updateProfileCursor(null);
        await this.updatePostCursor(null, null);
        this.logger.info('All cursors reset', { campaignId: this.campaignId });
    }
}

module.exports = { CursorManager };
