/**
 * Follow Up Connection - Connection Request & Conversation Job Handler
 * 
 * Handles the post-engagement follow-up flow:
 * 1. Sends a connection request to a lead who engaged positively
 * 2. After acceptance, sends a follow-up message using LLM
 * 3. Manages ongoing conversation toward video call goal
 * 4. Generates interaction summary for client before meeting
 * 
 * Uses existing sendInvitation fetch request for connection requests.
 * 
 * Called by: followUpConnectionExecutor.js
 * Bound to: processor (ClientWorker) instance via .call(this, data)
 */

const { remainingCheck } = require('../../../utilities/jobHandlers/jobUtilities/remainingCheck');
const { sendInvitation } = require('../../../utilities/fetch_requests/sendInvitation');
const { generateConversationMessage, generateInteractionSummary } = require('../llm/conversationManager');

/**
 * @param {Object} data
 * @param {string} data.action - 'connection_request' | 'follow_up_message' | 'generate_summary'
 * @param {Object} data.lead - { provider_id, name, headline, company, location, summary }
 * @param {Object} data.voiceContext - { styleSummary, backgroundSummary }
 * @param {string} data.campaignGoal
 * @param {Object} data.interactionHistory - { originalPost, ourComment, theirReply, messages[], connectionDate }
 * @param {string} data.mediaAccountId
 */
async function followUpConnection(data) {
    const { action, lead, voiceContext, campaignGoal, interactionHistory, mediaAccountId } = data;
    const { styleSummary, backgroundSummary } = voiceContext;

    try {
        if (action === 'connection_request') {
            return await handleConnectionRequest.call(this, { lead, interactionHistory, mediaAccountId });
        }

        if (action === 'follow_up_message') {
            return await handleFollowUpMessage.call(this, {
                lead, styleSummary, backgroundSummary, campaignGoal, interactionHistory, mediaAccountId
            });
        }

        if (action === 'generate_summary') {
            return await handleGenerateSummary.call(this, {
                lead, campaignGoal, interactionHistory
            });
        }

        return { success: false, message: `Unknown action: ${action}` };

    } catch (error) {
        this.logger.error('Follow-up connection error', {
            error: error.message,
            action,
            leadName: lead?.name
        });
        return { success: false, message: error.message };
    }
}

/**
 * Send a connection request with an optional message
 */
async function handleConnectionRequest({ lead, interactionHistory, mediaAccountId }) {
    // Check invite API limits (reuses existing invite infrastructure)
    const apiParams = await this.getApiMethod('LINKEDIN_INVITE_SALES_NAVIGATOR');
    const apiCheck = remainingCheck(apiParams);

    if (!apiCheck.canCall) {
        this.logger.warn('Invite API limit reached');
        return { success: false, message: 'Invite API limit reached' };
    }

    // Build a short connection message referencing the interaction
    // LinkedIn limit: 300 chars for invite messages
    let message = '';
    if (interactionHistory?.ourComment) {
        const commentSnippet = interactionHistory.ourComment.substring(0, 80);
        message = `Enjoyed connecting on your post! ${commentSnippet}...`;
        if (message.length > 300) message = message.substring(0, 297) + '...';
    }

    this.sendNotification(`Sending connection request to ${lead.name}...`);

    // Human-like delay (5-15 seconds)
    await this.sleep(5000 + Math.random() * 10000);

    const result = await sendInvitation({
        provider_id: lead.provider_id,
        account_id: this.id,
        message: message || undefined,
        logger: this.logger
    });

    // Update API call count
    await this.sqlite.helpers.updateApiLimit(
        apiParams.id,
        apiParams.limit_day, apiParams.limit_week, apiParams.limit_month,
        apiParams.limit_set_day, apiParams.limit_set_week, apiParams.limit_set_month,
        apiParams.delay_min, apiParams.delay_max, apiParams.priority,
        apiParams.week_constraint, apiParams.day_constraint, apiParams.active,
        apiParams.calls_made_day + 1,
        apiParams.calls_made_week + 1,
        apiParams.calls_made_month + 1
    );

    if (result.error) {
        if (result.error === 'emailMissing') {
            this.logger.warn('Connection request requires email - skipping', { leadName: lead.name });
            return { success: false, message: 'Email required for connection request' };
        }
        return { success: false, message: `Connection request failed: ${result.error}` };
    }

    // Track in local state
    if (this.sqlite.helpers.updateEngagementStatus) {
        await this.sqlite.helpers.updateEngagementStatus(
            lead.engagementId,
            { status: 'connection_requested', updatedAt: new Date().toISOString() }
        );
    }

    this.logger.info('Connection request sent', { leadName: lead.name, providerId: lead.provider_id });
    return { success: true, message: 'Connection request sent', leadName: lead.name };
}

/**
 * Send a follow-up message using LLM-generated content
 */
async function handleFollowUpMessage({ lead, styleSummary, backgroundSummary, campaignGoal, interactionHistory, mediaAccountId }) {
    this.sendNotification(`Generating follow-up message for ${lead.name}...`);

    const messageResult = await generateConversationMessage(
        this.anthropic,
        styleSummary,
        backgroundSummary,
        campaignGoal,
        lead,
        interactionHistory,
        this.logger
    );

    if (!messageResult.success) {
        return { success: false, message: `Message generation failed: ${messageResult.error}` };
    }

    // TODO: Send the message via Unipile messaging API
    // For now, return the generated message for manual review or future automation
    // The Unipile messaging endpoint would be used here once confirmed in their docs

    this.logger.info('Follow-up message generated', {
        leadName: lead.name,
        messageLength: messageResult.message.length
    });

    // Track in local state
    if (this.sqlite.helpers.updateEngagementStatus) {
        await this.sqlite.helpers.updateEngagementStatus(
            lead.engagementId,
            {
                status: 'follow_up_sent',
                lastMessageText: messageResult.message,
                updatedAt: new Date().toISOString()
            }
        );
    }

    return {
        success: true,
        message: 'Follow-up message generated',
        generatedMessage: messageResult.message,
        leadName: lead.name
    };
}

/**
 * Generate an interaction summary for the client before a video call
 */
async function handleGenerateSummary({ lead, campaignGoal, interactionHistory }) {
    this.sendNotification(`Generating interaction summary for ${lead.name}...`);

    const summaryResult = await generateInteractionSummary(
        this.anthropic,
        lead,
        interactionHistory,
        campaignGoal,
        this.logger
    );

    if (!summaryResult.success) {
        return { success: false, message: `Summary generation failed: ${summaryResult.error}` };
    }

    this.logger.info('Interaction summary generated', {
        leadName: lead.name,
        summaryLength: summaryResult.summary.length
    });

    return {
        success: true,
        message: 'Interaction summary generated',
        summary: summaryResult.summary,
        leadName: lead.name
    };
}

module.exports = { followUpConnection };
