const { remainingCheck } = require('./jobUtilities/remainingCheck');
const { rawQuery, readRecord, updateRecord } = require('../../../utilities/database/postgres/queries/CorePgCRUD');
const { createInvitation, invitationExists } = require('../../../utilities/database/postgres/inviteDbManagement/inviteCrud');
const { getActiveClassicLLMInviteSequence } = require('../../../utilities/database/postgres/query_builders/queryBuilder');
const { sendInvitation } = require('../fetch_requests/sendInvitation');
const { getProfileByIdentifier } = require('../fetch_requests/getProfileByIdentifier');
const { getOwnProfile } = require('../fetch_requests/getOwnProfile');
const { generateConnectionRequestMessage } = require('../llm/connectionRequestMessageGenerator');

async function updateApiUsage(worker, api) {
    const calls_made_day = (api.calls_made_day || 0) + 1;
    const calls_made_week = (api.calls_made_week || 0) + 1;
    const calls_made_month = (api.calls_made_month || 0) + 1;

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
        calls_made_day,
        calls_made_week,
        calls_made_month
    );

    return { calls_made_day, calls_made_week, calls_made_month };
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

function profileEligibleForInvite(item) {
    if (!item) return false;
    if (item.network_distance === 'DISTANCE_1') return false;
    return true;
}

function isMissingEmailInviteError(inviteError) {
    if (!inviteError) return false;

    if (inviteError === 'emailMissing') {
        return true;
    }

    if (typeof inviteError === 'object') {
        return inviteError.type === 'errors/missing_parameters' || inviteError.type === 'emailMissing';
    }

    return false;
}

async function sendLNInvitesWithLLM() {
    let searchApi = null;
    let profileApi = null;
    let ownProfileApi = null;
    let sendApi = null;
    let stopForDayDueToEmailRequirement = false;

    try {
        sendApi = await this.getApiMethod('LINKEDIN_INVITE_CLASSIC');
        searchApi = await this.getApiMethod('LINKEDIN_CLASSIC_PEOPLE_SEARCH');
        profileApi = await this.getApiMethod('LINKEDIN_GET_PROFILE_BY_IDENTIFIER');
        ownProfileApi = await this.getApiMethod('LINKEDIN_GET_OWN_PROFILE');

        const apiChecks = [
            { label: 'LINKEDIN_INVITE_CLASSIC', api: sendApi },
            { label: 'LINKEDIN_CLASSIC_PEOPLE_SEARCH', api: searchApi },
            { label: 'LINKEDIN_GET_PROFILE_BY_IDENTIFIER', api: profileApi },
            { label: 'LINKEDIN_GET_OWN_PROFILE', api: ownProfileApi }
        ];

        for (const check of apiChecks) {
            const result = remainingCheck(check.api);
            if (!result.canCall) {
                this.logger.info(`API limit reached before run: ${check.label}`, result);
                this.apiLimitReachedCleanup(check.label);
                return { success: true, message: `${check.label} limit reached`, errors: null };
            }
        }

        const joinedDataQuery = getActiveClassicLLMInviteSequence(this.mediaAccountId);
        const joinedDataResult = await rawQuery(joinedDataQuery, this.logger);
        if (!joinedDataResult?.data?.length) {
            this.logger.info('No active invite sequences found');
            return { success: true, message: 'No active invite sequences found', errors: null };
        }

        const activeInviteSequence = joinedDataResult.data[0];
        const peopleSearchId = activeInviteSequence.peopleSearchId;
        if (!peopleSearchId) {
            return { success: false, message: 'No peopleSearchId found', errors: ['missing_people_search_id'] };
        }

        const savedFormResult = await readRecord('cpeoplesearch', { id: peopleSearchId }, this.logger);
        if (!savedFormResult?.success || !savedFormResult.data?.length) {
            return { success: true, message: 'No saved form found for invite sequence', errors: null };
        }

        const savedForm = savedFormResult.data[0];
        let cursor = savedForm.cursor || null;

        if (!this.anthropic) {
            throw new Error('Anthropic client is not initialized on worker');
        }

        const ownDelayOk = await awaitApiDelay(this, ownProfileApi, 'Own profile fetch');
        if (!ownDelayOk) {
            return { success: true, message: 'Interrupted while waiting for own profile API', interrupted: true };
        }

        const ownProfileResult = await getOwnProfile(this.id, this.logger);
        if (ownProfileResult.error || !ownProfileResult.response) {
            throw new Error(`Failed to retrieve own profile: ${JSON.stringify(ownProfileResult.error)}`);
        }
        await updateApiUsage(this, ownProfileApi);

        let running = true;
        let consecutiveEmailMissingSkips = 0;
        const maxConsecutiveEmailMissingSkips = 3;

        while (running) {
            if ((this.currentTask?.calls || 0) <= 0) {
                this.logger.info('Invite sending calls limit reached for current task');
                break;
            }

            searchApi = await this.getApiMethod('LINKEDIN_CLASSIC_PEOPLE_SEARCH');
            if (!remainingCheck(searchApi).canCall) {
                this.apiLimitReachedCleanup('LINKEDIN_CLASSIC_PEOPLE_SEARCH');
                running = false;
                break;
            }

            const searchDelayOk = await awaitApiDelay(this, searchApi, 'Classic search');
            if (!searchDelayOk) {
                return { success: true, message: 'Interrupted while waiting for search API', interrupted: true };
            }

            const performLinkedinSearch = require('../fetch_requests/performLinkedinSearch').performLinkedinSearch;
            const searchResult = await performLinkedinSearch(this.id, this.logger, { ...savedForm, cursor });

            if (searchResult.error) {
                throw new Error(`Error performing LinkedIn search: ${JSON.stringify(searchResult.error)}`);
            }

            if (!searchResult.response?.items?.length) {
                this.logger.info('No more search results found, pagination exhausted');
                await updateRecord('cpeoplesearch', savedForm.id, { formState: 'exhausted' }, this.logger);
                await updateRecord('cpeoplesearch_llmoutreach', activeInviteSequence.id, { isCompleted: true }, this.logger);
                running = false;
                break;
            }

            await updateApiUsage(this, searchApi);

            if (searchResult.response.cursor) {
                cursor = searchResult.response.cursor;
                await updateRecord('cpeoplesearch', savedForm.id, { cursor }, this.logger);
            }

            const profilesToInvite = searchResult.response.items.filter(profileEligibleForInvite);

            const maxInvites = Math.min(this.currentTask.calls, profilesToInvite.length);
            for (let i = 0; i < maxInvites; i++) {
                const profile = profilesToInvite[i];

                const alreadyInvited = await invitationExists(profile.id, this.mediaAccountId);
                if (alreadyInvited) {
                    consecutiveEmailMissingSkips = 0;
                    continue;
                }

                profileApi = await this.getApiMethod('LINKEDIN_GET_PROFILE_BY_IDENTIFIER');
                if (!remainingCheck(profileApi).canCall) {
                    this.apiLimitReachedCleanup('LINKEDIN_GET_PROFILE_BY_IDENTIFIER');
                    running = false;
                    break;
                }

                const profileDelayOk = await awaitApiDelay(this, profileApi, 'Profile fetch');
                if (!profileDelayOk) {
                    return { success: true, message: 'Interrupted while waiting for profile API', interrupted: true };
                }

                const profileResult = await getProfileByIdentifier(this.id, profile.id, this.logger);
                if (profileResult.error || !profileResult.response) {
                    consecutiveEmailMissingSkips = 0;
                    this.logger.warn('Skipping profile due to retrieval error', {
                        profileId: profile.id,
                        error: profileResult.error
                    });
                    continue;
                }
                await updateApiUsage(this, profileApi);

                const llmMessageResult = await generateConnectionRequestMessage(
                    this.anthropic,
                    ownProfileResult.response,
                    profileResult.response,
                    this.logger,
                    { maxChars: 300 }
                );

                if (!llmMessageResult.success || !llmMessageResult.message) {
                    consecutiveEmailMissingSkips = 0;
                    this.logger.warn('Skipping profile due to LLM message generation failure', {
                        profileId: profile.id,
                        error: llmMessageResult.error
                    });
                    continue;
                }

                sendApi = await this.getApiMethod('LINKEDIN_INVITE_CLASSIC');
                if (!remainingCheck(sendApi).canCall) {
                    this.apiLimitReachedCleanup('LINKEDIN_INVITE_CLASSIC');
                    running = false;
                    break;
                }

                const sendDelayOk = await awaitApiDelay(this, sendApi, 'Invite send');
                if (!sendDelayOk) {
                    return { success: true, message: 'Interrupted while waiting for message API', interrupted: true };
                }

                const inviteResult = await sendInvitation({
                    provider_id: profile.id,
                    account_id: this.id,
                    user_email: profile.user_email || null,
                    message: llmMessageResult.message,
                    logger: this.logger
                });

                if (isMissingEmailInviteError(inviteResult.error)) {
                    consecutiveEmailMissingSkips += 1;
                    this.logger.warn('Skipping profile due to missing email requirement', {
                        profileId: profile.id,
                        profileName: profile.name,
                        error: inviteResult.error,
                        consecutiveEmailMissingSkips,
                        maxConsecutiveEmailMissingSkips
                    });

                    if (consecutiveEmailMissingSkips >= maxConsecutiveEmailMissingSkips) {
                        this.logger.info('Stopping classic LLM invite run for today due to consecutive email-required profiles', {
                            mediaAccountId: this.mediaAccountId,
                            consecutiveEmailMissingSkips,
                            maxConsecutiveEmailMissingSkips
                        });
                        stopForDayDueToEmailRequirement = true;
                        running = false;
                        break;
                    }

                    continue;
                }

                if (inviteResult.error) {
                    this.logger.error('Error sending LLM-generated invite', {
                        profileId: profile.id,
                        error: inviteResult.error
                    });
                    this.pause('LinkedIn invitation sending fetch error');
                    throw new Error(`Error sending LinkedIn invitation: ${JSON.stringify(inviteResult.error)}`);
                }

                await createInvitation(inviteResult.response.invitation_id, profile.id, this.mediaAccountId, {
                    invitedUserName: profile.name || null,
                    connectionMessageId: null,
                    peopleSearchId: savedForm.id || null,
                    campaignId: activeInviteSequence.id || null
                });

                consecutiveEmailMissingSkips = 0;
                await updateApiUsage(this, sendApi);
                this.currentTask.calls -= 1;
            }

            if (stopForDayDueToEmailRequirement) {
                break;
            }

            if (!searchResult.response.cursor) {
                await updateRecord('cpeoplesearch', savedForm.id, { formState: 'exhausted' }, this.logger);
                await updateRecord('cpeoplesearch_llmoutreach', activeInviteSequence.id, { isCompleted: true }, this.logger);
                running = false;
                break;
            }
        }

        return {
            success: true,
            message: stopForDayDueToEmailRequirement
                ? 'Stopped for day after consecutive email-required profiles (Classic)'
                : 'LinkedIn invitations sent successfully with LLM messages (Classic)',
            errors: null
        };
    } catch (error) {
        this.logger.error('LinkedIn Classic LLM invitation sending error:', {
            message: error.message,
            stack: error.stack,
            searchApi: searchApi ? searchApi.id : 'not_loaded',
            profileApi: profileApi ? profileApi.id : 'not_loaded',
            ownProfileApi: ownProfileApi ? ownProfileApi.id : 'not_loaded',
            sendApi: sendApi ? sendApi.id : 'not_loaded'
        });
        throw error;
    }
}

module.exports = { sendLNInvitesWithLLM };
