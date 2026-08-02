const { rawQuery } = require('../../../utilities/database/postgres/queries/CorePgCRUD');
const { remainingCheck } = require('./jobUtilities/remainingCheck');
const { sendInvitation } = require('../fetch_requests/sendInvitation');
const { createInvitation, invitationExists } = require('../../../utilities/database/postgres/inviteDbManagement/inviteCrud');

async function updateApiUsage(worker, api) {
    const callsMadeDay = (api.calls_made_day || 0) + 1;
    const callsMadeWeek = (api.calls_made_week || 0) + 1;
    const callsMadeMonth = (api.calls_made_month || 0) + 1;

    await worker.sqlite.helpers.updateApiLimit(
        api.id,
        api.limit_day,
        api.limit_week,
        api.limit_month,
        api.limit_set_day,
        api.limit_set_week,
        api.limit_set_month,
        api.delay_min,
        api.delay_max,
        api.priority,
        api.week_constraint,
        api.day_constraint,
        api.active,
        callsMadeDay,
        callsMadeWeek,
        callsMadeMonth
    );

    api.calls_made_day = callsMadeDay;
    api.calls_made_week = callsMadeWeek;
    api.calls_made_month = callsMadeMonth;
}

async function awaitApiDelay(worker, api, label) {
    const timeoutPromise = worker.timeoutHandler.createProcessorPromise(api.delay_min, api.delay_max);
    const timeoutRes = await timeoutPromise;

    if (timeoutRes === 'interrupted') {
        worker.logger.info(`${label} interrupted by incoming task`);
        return false;
    }

    return true;
}

async function getCampaign(processor, listCampaignId) {
    const result = await rawQuery({
        text: `SELECT lc.id, lc.name, lc."workerId", lc."scheduledDate", lc.active
               FROM list_campaign lc
               WHERE lc.id = $1 AND lc."workerId" = $2`,
        values: [listCampaignId, processor.mediaAccountId]
    }, processor.logger);

    return result?.data?.[0] || null;
}

async function getPendingOutreachProfiles(processor, listCampaignId, limit) {
    const result = await rawQuery({
        text: `SELECT lco.id, lco."profileId"
               FROM list_campaign_outreach lco
               JOIN list_campaign lc ON lc.id = lco."listCampaignId"
               LEFT JOIN "Invitation" inv
                 ON inv."invitedUserId" = lco."profileId"
                AND inv."mediaAccountId" = lc."workerId"
               WHERE lco."listCampaignId" = $1
               AND lc."workerId" = $2
               AND lc.active = TRUE
               AND lco.sent = TRUE
               AND inv.id IS NULL
               AND lco."createdAt" <= NOW() - INTERVAL '3 days'
               ORDER BY lco."createdAt" ASC
               LIMIT $3`,
        values: [listCampaignId, processor.mediaAccountId, limit]
    }, processor.logger);

    return result?.data || [];
}

async function runListCampaignConnectionRequests(data) {
    const listCampaignId = data?.listCampaignId;
    const callLimit = Math.max(1, Number(data?.callNumber ?? this.currentTask?.calls ?? 1));

    if (!listCampaignId) {
        throw new Error('listCampaignId is required');
    }

    const campaign = await getCampaign(this, listCampaignId);
    if (!campaign) {
        throw new Error(`List campaign ${listCampaignId} not found for media account ${this.mediaAccountId}`);
    }

    const results = {
        listCampaignId,
        attempted: 0,
        sentConnections: 0,
        skipped: 0,
        errors: [],
    };

    const pendingProfiles = await getPendingOutreachProfiles(this, listCampaignId, Math.max(callLimit * 5, callLimit));

    for (const pendingProfile of pendingProfiles) {
        if (results.sentConnections >= callLimit) {
            break;
        }

        results.attempted += 1;

        let inviteApi = await this.getApiMethod('LINKEDIN_INVITE_CLASSIC');
        if (!remainingCheck(inviteApi).canCall) {
            if (typeof this.apiLimitReachedCleanup === 'function') {
                this.apiLimitReachedCleanup('LINKEDIN_INVITE_CLASSIC');
            }
            break;
        }

        const delayOk = await awaitApiDelay(this, inviteApi, 'List campaign connection request');
        if (!delayOk) {
            return { success: true, interrupted: true, results };
        }

        let inviteResult;
        try {
            inviteResult = await sendInvitation({
                provider_id: pendingProfile.profileId,
                account_id: this.id,
                message: null,
                logger: this.logger,
            });
        } catch (error) {
            results.skipped += 1;
            results.errors.push(`Connection request threw error for ${pendingProfile.profileId}: ${error.message}`);
            continue;
        }

        if (inviteResult.error === 'emailMissing') {
            await updateApiUsage(this, inviteApi);
            results.skipped += 1;
            continue;
        }

        if (inviteResult.error === 'alreadyInvited') {
            await updateApiUsage(this, inviteApi);
            try {
                const existsAlready = await invitationExists(pendingProfile.profileId, this.mediaAccountId);
                if (!existsAlready) {
                    await createInvitation(
                        `already-invited-${pendingProfile.profileId}`,
                        pendingProfile.profileId,
                        this.mediaAccountId,
                        { campaignId: listCampaignId }
                    );
                }
            } catch (inviteRecordError) {
                this.logger.warn('Failed to mirror already invited profile in Invitation table', {
                    profileId: pendingProfile.profileId,
                    error: inviteRecordError.message,
                });
            }
            results.sentConnections += 1;
            continue;
        }

        if (inviteResult.error) {
            if (inviteResult.error.shouldPause === true) {
                this.pause();
                return {
                    success: false,
                    results,
                    message: 'Worker paused due to non-retryable invite API error',
                };
            }
            results.skipped += 1;
            results.errors.push(`Connection request failed for ${pendingProfile.profileId}`);
            continue;
        }

        await updateApiUsage(this, inviteApi);

        const invitationId = inviteResult.response?.invitation_id || `list-campaign-${pendingProfile.profileId}-${Date.now()}`;
        await createInvitation(
            invitationId,
            pendingProfile.profileId,
            this.mediaAccountId,
            { campaignId: listCampaignId }
        );

        results.sentConnections += 1;
    }

    return {
        success: true,
        results,
        message: `Processed ${results.sentConnections} list campaign connection request(s)`,
    };
}

module.exports = { runListCampaignConnectionRequests };
