const { pool } = require('../pool');
const { createId } = require('@paralleldrive/cuid2');

/**
 * Check if any of the invited user IDs already exist for a media account
 * @param {string[]} invitedUserIds - Array of invited user IDs to check
 * @param {string} mediaAccountId - Media account ID
 * @returns {Promise<Array>} Array of existing invitation records
 */
async function checkExistingInvitations(invitedUserIds, mediaAccountId) {
    if (!invitedUserIds || invitedUserIds.length === 0) {
        return [];
    }

    const query = {
        text: `
            SELECT id, "inviteId", "invitedUserId", "mediaAccountId", "createdAt", "updatedAt"
            FROM "Invitation"
            WHERE "invitedUserId" = ANY($1::text[])
            AND "mediaAccountId" = $2
        `,
        values: [invitedUserIds, mediaAccountId]
    };

    try {
        const result = await pool.query(query);
        
        // Detailed debug logging
        console.log('=== checkExistingInvitations DETAILED DEBUG ===');
        console.log('Input invitedUserIds:', {
            count: invitedUserIds.length,
            ids: invitedUserIds,
            types: invitedUserIds.map((id, i) => ({ index: i, type: typeof id, value: id, length: id ? id.length : null }))
        });
        console.log('MediaAccountId:', { value: mediaAccountId, type: typeof mediaAccountId });
        console.log('Query results:', {
            count: result.rows.length,
            rows: result.rows.map(r => ({
                invitedUserId: r.invitedUserId,
                type: typeof r.invitedUserId,
                length: r.invitedUserId ? r.invitedUserId.length : null,
                mediaAccountId: r.mediaAccountId
            }))
        });
        
        if (result.rows.length > 0) {
            const foundIds = result.rows.map(r => r.invitedUserId);
            console.log('MATCH TEST:', {
                foundIds: foundIds,
                searchIds: invitedUserIds,
                matches: foundIds.map(fid => ({
                    foundId: fid,
                    foundInSearch: invitedUserIds.includes(fid),
                    stringMatch: invitedUserIds.some(sid => sid === fid),
                    exactMatch: invitedUserIds.some(sid => sid === fid && typeof sid === typeof fid)
                }))
            });
        }
        
        return result.rows;
    } catch (error) {
        console.error('Error checking existing invitations:', error);
        throw error;
    }
}

/**
 * Create a new invitation record
 * @param {string} inviteId - Unipile invite ID
 * @param {string} invitedUserId - LinkedIn user ID being invited
 * @param {string} mediaAccountId - Media account ID
 * @param {Object} [extras] - Optional extra fields
 * @param {string} [extras.invitedUserName] - Name of the invited user
 * @param {string} [extras.connectionMessageId] - Connection message template ID used
 * @returns {Promise<Object>} Created invitation record or existing record if already exists
 */
async function createInvitation(inviteId, invitedUserId, mediaAccountId, extras = {}) {
    const id = createId();
    const { invitedUserName = null, connectionMessageId = null } = extras;
    
    const query = {
        text: `
            INSERT INTO "Invitation" (id, "inviteId", "invitedUserId", "mediaAccountId", "invitedUserName", "connectionMessageId", "createdAt", "updatedAt")
            VALUES ($1, $2, $3, $4, $5, $6, NOW(), NOW())
            ON CONFLICT ("invitedUserId", "mediaAccountId") 
            DO UPDATE SET "updatedAt" = NOW()
            RETURNING id, "inviteId", "invitedUserId", "mediaAccountId", "invitedUserName", "connectionMessageId", "createdAt", "updatedAt"
        `,
        values: [id, inviteId, invitedUserId, mediaAccountId, invitedUserName, connectionMessageId]
    };

    try {
        const result = await pool.query(query);
        return result.rows[0];
    } catch (error) {
        console.error('Error creating invitation:', error);
        throw error;
    }
}

/**
 * Check if an invitation already exists for a user
 * @param {string} invitedUserId - LinkedIn user ID
 * @param {string} mediaAccountId - Media account ID
 * @returns {Promise<boolean>} True if invitation already exists
 */
async function invitationExists(invitedUserId, mediaAccountId) {
    const query = {
        text: `
            SELECT id FROM "Invitation"
            WHERE "invitedUserId" = $1
            AND "mediaAccountId" = $2
            LIMIT 1
        `,
        values: [invitedUserId, mediaAccountId]
    };

    try {
        const result = await pool.query(query);
        return result.rowCount > 0;
    } catch (error) {
        console.error('Error checking if invitation exists:', error);
        throw error;
    }
}

/**
 * Delete invitations by invited user IDs and media account
 * @param {string[]} invitedUserIds - Array of invited user IDs to delete
 * @param {string} mediaAccountId - Media account ID
 * @returns {Promise<number>} Number of deleted records
 */
async function deleteInvitationsByUserIds(invitedUserIds, mediaAccountId) {
    if (!invitedUserIds || invitedUserIds.length === 0) {
        return 0;
    }

    const query = {
        text: `
            DELETE FROM "Invitation"
            WHERE "invitedUserId" = ANY($1::text[])
            AND "mediaAccountId" = $2
        `,
        values: [invitedUserIds, mediaAccountId]
    };

    try {
        const result = await pool.query(query);
        return result.rowCount;
    } catch (error) {
        console.error('Error deleting invitations:', error);
        throw error;
    }
}

/**
 * Batch insert multiple invitations, skipping any that already exist
 * @param {Array} invitations - Array of invitation objects with inviteId, invitedUserId, mediaAccountId
 * @returns {Promise<Array>} Array of inserted/updated invitation records
 */
async function batchCreateInvitations(invitations) {
    if (!invitations || invitations.length === 0) {
        return [];
    }

    try {
        // Build the VALUES clause dynamically for all invitations
        const values = [];
        const placeholders = [];
        let paramIndex = 1;

        invitations.forEach((invite) => {
            const id = createId();
            values.push(id, invite.inviteId, invite.invitedUserId, invite.mediaAccountId, invite.invitedUserName || null, invite.connectionMessageId || null);
            placeholders.push(
                `($${paramIndex}, $${paramIndex + 1}, $${paramIndex + 2}, $${paramIndex + 3}, $${paramIndex + 4}, $${paramIndex + 5}, NOW(), NOW())`
            );
            paramIndex += 6;
        });

        const query = {
            text: `
                INSERT INTO "Invitation" (id, "inviteId", "invitedUserId", "mediaAccountId", "invitedUserName", "connectionMessageId", "createdAt", "updatedAt")
                VALUES ${placeholders.join(', ')}
                ON CONFLICT ("invitedUserId", "mediaAccountId") 
                DO UPDATE SET "updatedAt" = NOW()
                RETURNING id, "inviteId", "invitedUserId", "mediaAccountId", "invitedUserName", "connectionMessageId", "createdAt", "updatedAt"
            `,
            values: values
        };

        const result = await pool.query(query);
        return result.rows;
    } catch (error) {
        console.error('Error batch creating invitations:', error);
        throw error;
    }
}

module.exports = {
    checkExistingInvitations,
    createInvitation,
    invitationExists,
    deleteInvitationsByUserIds,
    batchCreateInvitations
};
