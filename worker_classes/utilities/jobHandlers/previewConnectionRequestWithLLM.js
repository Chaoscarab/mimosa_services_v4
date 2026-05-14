const { readRecord, updateRecord } = require('../../../utilities/database/postgres/queries/CorePgCRUD');
const { invitationExists } = require('../../../utilities/database/postgres/inviteDbManagement/inviteCrud');
const { getProfileByIdentifier } = require('../fetch_requests/getProfileByIdentifier');
const { getOwnProfile } = require('../fetch_requests/getOwnProfile');
const { getSNPeopleSearchFormById } = require('./jobUtilities/getSNPeopleSearchForm');
const { performLinkedinSearch } = require('../fetch_requests/performLinkedinSearch');
const { generateConnectionRequestMessage, compactProfile } = require('../llm/connectionRequestMessageGenerator');
const { remainingCheck } = require('./jobUtilities/remainingCheck');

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

function classicProfileEligibleForInvite(item) {
    if (!item) return false;
    if (item.network_distance === 'DISTANCE_1') return false;
    if (item.network_distance === 'DISTANCE_3' && item.open_profile !== true) return false;
    return true;
}

function snProfileEligibleForInvite(item) {
    if (!item) return false;
    if (item.pending_invitation === true) return false;
    if (item.network_distance === 'OUT_OF_NETWORK') return false;
    if (item.network_distance === 'DISTANCE_1') return false;
    if (item.network_distance === 'DISTANCE_3' && item.open_profile !== true) return false;
    return true;
}

function buildPreviewDocument({ searchType, ownProfile, targetProfile, generatedMessage }) {
    return [
        'LLM Connection Request Preview',
        `Search type: ${searchType}`,
        '',
        'Sender profile:',
        JSON.stringify(compactProfile(ownProfile), null, 2),
        '',
        'Target profile:',
        JSON.stringify(compactProfile(targetProfile), null, 2),
        '',
        'Generated connection request:',
        generatedMessage,
        ''
    ].join('\n');
}

async function getSavedSearch(worker, searchType, peopleSearchId) {
    if (searchType === 'classic') {
        const savedFormResult = await readRecord('cpeoplesearch', { id: peopleSearchId }, worker.logger);
        if (!savedFormResult?.success || !savedFormResult.data?.length) {
            return null;
        }

        return savedFormResult.data[0];
    }

    if (searchType === 'sn') {
        const savedFormResult = await getSNPeopleSearchFormById(peopleSearchId, worker.logger);
        if (!savedFormResult?.success || !savedFormResult.form) {
            return null;
        }

        return savedFormResult.form;
    }

    throw new Error(`Unsupported search type: ${searchType}`);
}

async function runSearch(worker, searchType, savedForm) {
    if (searchType === 'classic') {
        const searchApi = await worker.getApiMethod('LINKEDIN_CLASSIC_PEOPLE_SEARCH');
        const apiCheck = remainingCheck(searchApi);
        if (!apiCheck.canCall) {
            worker.apiLimitReachedCleanup('LINKEDIN_CLASSIC_PEOPLE_SEARCH');
            throw new Error('Classic people search API limit reached');
        }

        const searchDelayOk = await awaitApiDelay(worker, searchApi, 'Classic search preview');
        if (!searchDelayOk) {
            throw new Error('Preview interrupted while waiting for classic search API');
        }

        const searchResult = await performLinkedinSearch(worker.id, worker.logger, { ...savedForm, cursor: savedForm.cursor || null });
        if (searchResult.error) {
            throw new Error(`Error performing classic LinkedIn search: ${JSON.stringify(searchResult.error)}`);
        }

        await updateApiUsage(worker, searchApi);

        if (searchResult.response?.cursor) {
            await updateRecord('cpeoplesearch', savedForm.id, { cursor: searchResult.response.cursor }, worker.logger);
        }

        return Array.isArray(searchResult.response?.items) ? searchResult.response.items : [];
    }

    const searchApi = await worker.getApiMethod('LINKEDIN_SALES_NAVIGATOR_SEARCH');
    const apiCheck = remainingCheck(searchApi);
    if (!apiCheck.canCall) {
        worker.apiLimitReachedCleanup('LINKEDIN_SALES_NAVIGATOR_SEARCH');
        throw new Error('Sales Navigator search API limit reached');
    }

    const searchResult = await worker.snPeopleSearch({
        searchParams: { ...savedForm, cursor: savedForm.cursor || null },
        mediaAccountId: worker.mediaAccountId
    });

    await updateApiUsage(worker, searchApi);

    if (searchResult?.cursor) {
        await updateRecord('snpeoplesearch', savedForm.id, { cursor: searchResult.cursor }, worker.logger);
    }

    return Array.isArray(searchResult?.results) ? searchResult.results : [];
}

async function previewConnectionRequestWithLLM() {
    const { searchType, peopleSearchId } = this.currentTask?.input || {};

    if (!searchType || !peopleSearchId) {
        throw new Error('searchType and peopleSearchId are required for preview');
    }

    if (!this.anthropic) {
        throw new Error('Anthropic client is not initialized on worker');
    }

    const savedForm = await getSavedSearch(this, searchType, peopleSearchId);
    if (!savedForm) {
        throw new Error('Saved people search not found');
    }

    const ownProfileApi = await this.getApiMethod('LINKEDIN_GET_OWN_PROFILE');
    if (!remainingCheck(ownProfileApi).canCall) {
        this.apiLimitReachedCleanup('LINKEDIN_GET_OWN_PROFILE');
        throw new Error('Own profile API limit reached');
    }

    const ownDelayOk = await awaitApiDelay(this, ownProfileApi, 'Own profile preview fetch');
    if (!ownDelayOk) {
        throw new Error('Preview interrupted while waiting for own profile API');
    }

    const ownProfileResult = await getOwnProfile(this.id, this.logger);
    if (ownProfileResult.error || !ownProfileResult.response) {
        throw new Error(`Failed to retrieve own profile: ${JSON.stringify(ownProfileResult.error)}`);
    }
    await updateApiUsage(this, ownProfileApi);

    const profiles = await runSearch(this, searchType, savedForm);
    const eligibleProfiles = profiles.filter(searchType === 'classic' ? classicProfileEligibleForInvite : snProfileEligibleForInvite);

    let selectedProfile = null;
    for (const candidate of eligibleProfiles) {
        const alreadyInvited = await invitationExists(candidate.id, this.mediaAccountId);
        if (!alreadyInvited) {
            selectedProfile = candidate;
            break;
        }
    }

    if (!selectedProfile) {
        return {
            success: true,
            searchType,
            savedSearch: { id: savedForm.id, name: savedForm.name || null },
            profilesScanned: eligibleProfiles.length,
            message: 'No eligible profile found for preview',
            generatedMessage: null,
            documentText: null,
            targetProfile: null,
            ownProfile: compactProfile(ownProfileResult.response)
        };
    }

    const profileApi = await this.getApiMethod('LINKEDIN_GET_PROFILE_BY_IDENTIFIER');
    if (!remainingCheck(profileApi).canCall) {
        this.apiLimitReachedCleanup('LINKEDIN_GET_PROFILE_BY_IDENTIFIER');
        throw new Error('Profile detail API limit reached');
    }

    const profileDelayOk = await awaitApiDelay(this, profileApi, 'Preview profile fetch');
    if (!profileDelayOk) {
        throw new Error('Preview interrupted while waiting for profile detail API');
    }

    const profileResult = await getProfileByIdentifier(this.id, selectedProfile.id, this.logger);
    if (profileResult.error || !profileResult.response) {
        throw new Error(`Failed to retrieve preview target profile: ${JSON.stringify(profileResult.error)}`);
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
        throw new Error(llmMessageResult.error || 'LLM failed to generate connection request preview');
    }

    return {
        success: true,
        searchType,
        savedSearch: { id: savedForm.id, name: savedForm.name || null },
        profilesScanned: eligibleProfiles.length,
        selectedProfileId: selectedProfile.id,
        ownProfile: compactProfile(ownProfileResult.response),
        targetProfile: compactProfile(profileResult.response),
        generatedMessage: llmMessageResult.message,
        documentText: buildPreviewDocument({
            searchType,
            ownProfile: ownProfileResult.response,
            targetProfile: profileResult.response,
            generatedMessage: llmMessageResult.message
        })
    };
}

module.exports = { previewConnectionRequestWithLLM };