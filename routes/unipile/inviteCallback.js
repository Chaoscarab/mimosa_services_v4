const config = require('@config');
const express = require('express');
const router = express.Router();
const { readRecord } = require('../../utilities/database/postgres/queries/CorePgCRUD');
const { findInvitationByProviderUser, updateInvitationStatus, incrementCampaignAccepted } = require('../../utilities/database/postgres/inviteDbManagement/inviteCrud');
const { AppLogger } = require('../../utilities/winston/winston');

// Initialize logger
const logger = new AppLogger({
    ...config.winston, 
    logDir: `${config.winston.logDir}/app/unipile-webhooks`
});

/**
 * Webhook endpoint for Unipile new_relation events
 * Handles when a LinkedIn invitation is accepted
 * 
 * Expected payload:
 * {
 *   "event": "new_relation",
 *   "account_id": "SDF4tGaPSPSzNe1D1xsOs",
 *   "account_type": "LINKEDIN",
 *   "webhook_name": "",
 *   "user_full_name": "John Doe",
 *   "user_provider_id": "ACoAAAh_Ffqss54sqAGQOD8u7sl5of04y9_3AwyM",
 *   "user_public_identifier": "john-doe",
 *   "user_profile_url": "https://www.linkedin.com/in/john-doe/",
 *   "user_picture_url": "https://media.licdn.com/..."
 * }
 */
router.post('/new-relation', async (req, res) => {
    const startTime = Date.now();
    
    try {
        const {
            event,
            account_id,
            account_type,
            user_full_name,
            user_provider_id,
            user_public_identifier,
            user_profile_url,
            user_picture_url
        } = req.body;

        // Validate required fields
        if (!event || event !== 'new_relation') {
            logger.warn('Invalid webhook event type', { event, body: req.body });
            return res.status(400).json({
                success: false,
                error: 'Invalid event type. Expected "new_relation"'
            });
        }

        if (!account_id || !user_provider_id) {
            logger.warn('Missing required fields', { account_id, user_provider_id });
            return res.status(400).json({
                success: false,
                error: 'Missing required fields: account_id and user_provider_id'
            });
        }

        logger.info('Received new_relation webhook', {
            account_id,
            account_type,
            user_provider_id,
            user_full_name,
            user_public_identifier
        });

        // Find the MediaAccount by Unipile account_id
        const mediaAccountResult = await readRecord('MediaAccount', {
            providerId: account_id
        });

        if (!mediaAccountResult || !mediaAccountResult.success || mediaAccountResult.rowCount === 0) {
            logger.warn('MediaAccount not found for Unipile account_id', { account_id });
            return res.status(404).json({
                success: false,
                error: 'MediaAccount not found for this Unipile account'
            });
        }

        const mediaAccount = mediaAccountResult.data[0];

        logger.info('Found MediaAccount', {
            mediaAccountId: mediaAccount.id,
            unipileAccountId: account_id
        });

        // Find the invitation record for this user
        const invitation = await findInvitationByProviderUser(user_provider_id, mediaAccount.id);

        const duration = Date.now() - startTime;

        if (invitation) {
            // Update invitation status from pending to accepted
            await updateInvitationStatus(invitation.id, 'accepted');

            // If the invitation has a campaign, increment the accepted count
            if (invitation.campaignId) {
                try {
                    await incrementCampaignAccepted(invitation.campaignId, invitation.connectionMessageId);
                    logger.info('Incremented campaign accepted count', {
                        campaignId: invitation.campaignId,
                        connectionMessageId: invitation.connectionMessageId
                    });
                } catch (campaignErr) {
                    logger.warn('Failed to increment campaign accepted count', {
                        campaignId: invitation.campaignId,
                        error: campaignErr.message
                    });
                }
            }

            logger.info('Successfully processed new_relation webhook', {
                mediaAccountId: mediaAccount.id,
                user_provider_id,
                invitationId: invitation.id,
                campaignId: invitation.campaignId,
                duration
            });

            return res.status(200).json({
                success: true,
                message: 'New relation processed successfully',
                data: {
                    mediaAccountId: mediaAccount.id,
                    user_provider_id,
                    user_full_name,
                    invitationUpdated: true,
                    campaignId: invitation.campaignId
                }
            });
        } else {
            // No invitation record found (invitation sent outside the system or already processed)
            logger.info('No invitation record found for accepted connection', {
                mediaAccountId: mediaAccount.id,
                user_provider_id,
                duration
            });

            return res.status(200).json({
                success: true,
                message: 'New relation acknowledged (no invitation record found)',
                data: {
                    mediaAccountId: mediaAccount.id,
                    user_provider_id,
                    user_full_name,
                    invitationUpdated: false
                }
            });
        }

    } catch (error) {
        const duration = Date.now() - startTime;
        
        logger.error('Error processing new_relation webhook', {
            error: error.message,
            stack: error.stack,
            body: req.body,
            duration
        });

        return res.status(500).json({
            success: false,
            error: 'Internal server error processing webhook',
            message: error.message
        });
    }
});

/**
 * Health check endpoint for webhook
 */
router.get('/health', (req, res) => {
    res.status(200).json({
        success: true,
        message: 'Unipile webhook endpoint is healthy',
        timestamp: new Date().toISOString()
    });
});

module.exports = router;
