let {remainingCheck} = require('./jobUtilities/remainingCheck');
const { rawQuery, readRecord, updateRecord } = require('../../../utilities/database/postgres/queries/CorePgCRUD');
const {checkExistingInvitations, createInvitation, invitationExists} = require('../../../utilities/database/postgres/inviteDbManagement/inviteCrud');
const { getActiveInviteSequence } = require('../../../utilities/database/postgres/query_builders/queryBuilder');
const {formMap} = require('./jobUtilities/formMap');
const { performLinkedinSearch } = require('../fetch_requests/performLinkedinSearch');
const {sendInvitation} = require('../fetch_requests/sendInvitation');
const { testReport } = require('../../../utilities/reporting/testReport');

//"This invitation requires the user's email address." status:400 type "emailMissing" shares invalid parameters

async function inviteTest () {
    
    //logic to get linkedin search id based on type
    
    let searchAPI = null; // Declare outside try block to avoid reference errors
    let sendApi = null;
    let cursor = null;

    
    try{

        // Get API limits for creating posts
        sendApi = await this.getApiMethod('LINKEDIN_INVITE_CLASSIC');
        let sendApiCheck = remainingCheck(sendApi);

        if(!sendApiCheck.canCall){
            this.apiLimitReachedCleanup('LINKEDIN_INVITE_CLASSIC');
        }


        searchAPI = await this.getApiMethod('LINKEDIN_CLASSIC_PEOPLE_SEARCH')
        let searchApiCheck = remainingCheck(searchAPI);

        if(!searchApiCheck.canCall){
            this.apiLimitReachedCleanup('LINKEDIN_CLASSIC_PEOPLE_SEARCH');
        }
 
        // Get scheduled posts for today
        let joinedDataQuery = getActiveInviteSequence(this.mediaAccountId);
        let joinedDataResult = await rawQuery(joinedDataQuery, this.logger);

        if(!joinedDataResult || !joinedDataResult.data || joinedDataResult.data.length === 0){
            this.logger.info('No active invite sequences found');
            return { success: true, message: 'No active invite sequences found', errors: null };
        }
        let activeInviteSequence = joinedDataResult.data[0];
        this.logger.info('Active invite sequence data:', {
            activeInviteSequence,
            peopleSearchId: activeInviteSequence.peopleSearchId,
            connectionMessageId: activeInviteSequence.connectionMessageId
        });
        
        if(!activeInviteSequence.peopleSearchId){
            this.logger.error('No peopleSearchId found in active invite sequence');
            return { success: false, message: 'No peopleSearchId found', errors: ['missing_people_search_id'] };
        }
        
        let savedFormResult = await readRecord('cpeoplesearch', {id: activeInviteSequence.peopleSearchId}, this.logger);
        if(!savedFormResult || !savedFormResult.success || savedFormResult.rowCount === 0){
            this.logger.info('No saved form found for invite sequence', {peopleSearchId: activeInviteSequence.peopleSearchId});
            return { success: true, message: 'No saved form found for invite sequence', errors: null };
        }
        let savedForm = savedFormResult.data[0];

        let messageResult = await readRecord('connectionmessage', {id: activeInviteSequence.connectionMessageId}, this.logger); 
        if(!messageResult || !messageResult.success || messageResult.rowCount === 0){
            this.logger.info('No message found for invite sequence', {connectionMessageId: activeInviteSequence.connectionMessageId});
            return { success: true, message: 'No message found for invite sequence', errors: null };
        }
        let message = messageResult.data[0];

        this.logger.info('Retrieved saved form from database', {
            savedFormKeys: Object.keys(savedForm),
            savedFormSample: savedForm
        });

        let mappedFormResult = formMap(savedForm);
        if(!mappedFormResult.success){
            this.logger.error('Error mapping form', {error: mappedFormResult.message});
            return { success: false, message: 'Error mapping form', errors: [mappedFormResult.message] };
        }
        let mappedForm = mappedFormResult.mappedForm;

        this.logger.info('Form mapped successfully', {
            mappedFormKeys: Object.keys(mappedForm),
            mappedForm: mappedForm
        });

        // Continue with the rest of the logic

      

                // Perform LinkedIn search

                searchAPI = await this.getApiMethod('LINKEDIN_CLASSIC_PEOPLE_SEARCH');

                if(searchAPI.calls_made_day >= searchAPI.limit_day || searchAPI.calls_made_week >= searchAPI.limit_week){
                    this.logger.info('Search API limits reached during processing');
                    return { success: true, message: 'Search API limits reached', errors: null };
                }

                let timeoutPromise = this.timeoutHandler.createProcessorPromise(searchAPI.delay_min, searchAPI.delay_max);
                this.logger.info('Waiting for rate limit delay before search', {
                    delay_min: searchAPI.delay_min,
                    delay_max: searchAPI.delay_max,
                    expectedDelay: `${searchAPI.delay_min}-${searchAPI.delay_max}ms`
                });
                let timeoutRes = await timeoutPromise;
                this.logger.info('Rate limit delay completed, proceeding with search', {
                    timeoutResult: timeoutRes
                });

                
                if(timeoutRes === 'interrupted'){
                    this.logger.info('LinkedIn search rate limit delay interrupted - task will be re-queued');
                    return { success: true, message: 'Search rate limit delay was interrupted', errors: null };
                }

                if(!cursor && mappedForm.cursor){
                     cursor = mappedForm.cursor;
                }
                let searchResults = await performLinkedinSearch(this.id, this.logger, mappedForm, cursor);
               
                if(!searchResults){
                    this.logger.error('performLinkedinSearch returned null');
                    throw new Error('performLinkedinSearch returned null');
                }
                
                // Check for errors first before accessing response data
                if(searchResults.error){
                    this.logger.error('Error performing LinkedIn search', {error: searchResults.error});
                    
                    // Check if error is non-retryable and pause worker
                    if(searchResults.error.isRetryable === false){
                        this.logger.error('Non-retryable error detected - pausing worker', {
                            status: searchResults.error.status,
                            type: searchResults.error.type,
                            message: searchResults.error.message,
                            shouldReauth: searchResults.error.shouldReauth
                        });
                        this.pause();
                        return { success: false, message: 'Worker paused due to non-retryable error', error: searchResults.error };
                    }
                    
                    throw new Error(`Error performing LinkedIn search: ${JSON.stringify(searchResults.error)}`);
                }
                
                // Validate response structure
                if(!searchResults.response || !searchResults.response.items){
                    this.logger.error('Invalid search results structure', {searchResults});
                    throw new Error('Invalid search results structure - missing response.items');
                }
                
                // Update form with cursor if present in response
                if(searchResults.response.cursor){
                    cursor = searchResults.response.cursor;
                    await updateRecord('cpeoplesearch', savedForm.id, { cursor: cursor }, this.logger);
                    this.logger.info('Updated form with cursor for next search', {cursor});
                }
                if(this.date){
                    testReport({ api: 'Classic_Search', day: new Date().getDay(), newWeek: new Date().getDay() === 0? true : false, message: 'Classic_Search executed successfully' });
                }
                this.logger.info(`Successfully performed LinkedIn search with ${searchResults.response.items.length} results`);

                // Update search API call count (1 search performed)
                let calls_made_day = searchAPI.calls_made_day + 1;
                let calls_made_week = searchAPI.calls_made_week + 1;
                let calls_made_month = searchAPI.calls_made_month + 1;

                await this.sqlite.helpers.updateApiLimit(
                    searchAPI.id, 
                    searchAPI.limit_day, 
                    searchAPI.limit_week,
                    searchAPI.limit_month,
                    searchAPI.limit_set_day,
                    searchAPI.limit_set_week,
                    searchAPI.limit_set_month,
                    searchAPI.delay_min,
                    searchAPI.delay_max,
                    searchAPI.priority,
                    searchAPI.week_constraint,
                    searchAPI.day_constraint,
                    searchAPI.active,
                    calls_made_day, 
                    calls_made_week,
                    calls_made_month
                );

                if(calls_made_day >= searchAPI.limit_day || calls_made_week >= searchAPI.limit_week || calls_made_month >= searchAPI.limit_month){
                    this.logger.info('Search API limits reached after update');
                    this.apiLimitReachedCleanup('LINKEDIN_CLASSIC_PEOPLE_SEARCH');
                    return { success: true, message: 'Search API limits reached', errors: null };
                }

                // Check for existing invitations and filter profiles
                let userIdArr = searchResults.response.items.map(item => item.id);
                
                this.logger.info('Test: Checking existing invitations', {
                    profileIdCount: userIdArr.length,
                    firstFive: userIdArr.slice(0, 5)
                });
                
                let existingInvites = await checkExistingInvitations(userIdArr, this.mediaAccountId);
                
                // Build a Set for O(1) lookup performance
                const existingInviteIdSet = new Set();
                let matchedProfiles = [];
                existingInvites.forEach(invite => {
                    if (invite && invite.invitedUserId) {
                        existingInviteIdSet.add(invite.invitedUserId);
                        matchedProfiles.push({
                            invitedUserId: invite.invitedUserId,
                            inviteId: invite.inviteId,
                            mediaAccountId: invite.mediaAccountId
                        });
                    }
                });
                
                const existingInviteIds = Array.from(existingInviteIdSet);
                
                this.logger.info('Test: Database query returned existing invites', {
                    mediaAccountId: this.mediaAccountId,
                    queryParameter: this.mediaAccountId,
                    dbRecordsCount: existingInvites.length,
                    uniqueExistingIds: existingInviteIds.length,
                    existingIds: existingInviteIds,
                    matchedProfiles: matchedProfiles
                });
                
                // Filter out:
                // 1. Profiles that already have pending invitations
                // 2. 1st degree connections (DISTANCE_1) - don't invite people already connected
                // 3. DISTANCE_3 profiles without open_profile (require email for connection request)
                const profilesToInvite = searchResults.response.items.filter(item => {
                    const hasExistingInvite = existingInviteIdSet.has(item.id);
                    const is1stDegree = item.network_distance === 'DISTANCE_1';
                    const requiresEmail = item.network_distance === 'DISTANCE_3' && item.open_profile !== true;
                    return !hasExistingInvite && !is1stDegree && !requiresEmail;
                });
                
                // Detailed breakdown of removed profiles
                const firstDegreeProfiles = searchResults.response.items.filter(item => item.network_distance === 'DISTANCE_1');
                const duplicateProfiles = searchResults.response.items.filter(item => existingInviteIdSet.has(item.id));
                const emailRequiredProfiles = searchResults.response.items.filter(item => item.network_distance === 'DISTANCE_3' && item.open_profile !== true);
                
                this.logger.info('Test: Filtered profiles for invitation', {
                    mediaAccountId: this.mediaAccountId,
                    totalProfiles: searchResults.response.items.length,
                    existingInvitationsFound: existingInviteIds.length,
                    existingInviteSample: existingInviteIds.slice(0, 5),
                    duplicateCount: duplicateProfiles.length,
                    duplicateSample: duplicateProfiles.slice(0, 3).map(p => p.id),
                    firstDegreeCount: firstDegreeProfiles.length,
                    firstDegreeSample: firstDegreeProfiles.slice(0, 3).map(p => p.id),
                    emailRequiredCount: emailRequiredProfiles.length,
                    emailRequiredSample: emailRequiredProfiles.slice(0, 3).map(p => ({ id: p.id, distance: p.network_distance, open_profile: p.open_profile })),
                    profilesToInvite: profilesToInvite.length,
                    removed: searchResults.response.items.length - profilesToInvite.length,
                    filterCheck: {
                        expected_removed: existingInviteIds.length,
                        actual_removed: searchResults.response.items.length - profilesToInvite.length,
                        match: (searchResults.response.items.length - profilesToInvite.length) === existingInviteIds.length
                    }
                });

                if(profilesToInvite.length === 0){
                    this.logger.info('Test: No profiles available to invite (all already invited)');
                    return { success: true, message: 'No profiles available to invite', errors: null };
                }

                // Send invitation to first available profile only
                let profile = profilesToInvite[0];
                
                // Sanity check: verify this profile wasn't somehow in the filtered list
                if(existingInviteIds.includes(profile.id)){
                    this.logger.warn('CRITICAL: Profile slipped through filter despite being in existing invitations', {
                        profileId: profile.id,
                        shouldHaveBeenFiltered: true
                    });
                    return { success: true, message: `Profile ${profile.id} slipped through filtering`, errors: null };
                }
                
                let inviteTimeoutPromise = this.timeoutHandler.createProcessorPromise(sendApi.delay_min, sendApi.delay_max);
                this.logger.info('Waiting for rate limit delay before sending invite', {
                    delay_min: sendApi.delay_min,
                    delay_max: sendApi.delay_max,
                    expectedDelay: `${sendApi.delay_min}-${sendApi.delay_max}ms`
                });
                let timeoutProm = await inviteTimeoutPromise;
                this.logger.info('Rate limit delay completed, proceeding with invitation send', {
                    timeoutResult: timeoutProm
                });
                
                if(timeoutProm === 'interrupted'){
                    this.logger.info('Invitation send rate limit delay interrupted - task will be re-queued');
                    return { success: true, message: 'Invitation send delay was interrupted', errors: null, results: null };
                }

                sendApi = await this.getApiMethod('LINKEDIN_INVITE_CLASSIC');
                if(sendApi.calls_made_day >= sendApi.limit_day || sendApi.calls_made_week >= sendApi.limit_week){
                    this.logger.info('Send API limits reached during processing');
                    return { success: true, message: 'Send API limits reached', errors: null };
                }

                let inviteResult = await sendInvitation({
                    provider_id: profile.id,
                    account_id: this.id,
                    user_email: profile.user_email || null,
                    message: message.messageText,
                    logger: this.logger
                });
                
                if(this.date){
                    testReport({ api: 'LINKEDIN_INVITE_CLASSIC', day: new Date().getDay(), newWeek: new Date().getDay() === 0? true : false, message: `Invite sent to profile ${profile.id}` });
                }
                
                // Handle skippable errors
                if(inviteResult.error === 'emailMissing'){
                    this.logger.warn(`Test: Skipped invite to profile ${profile.id} due to missing email address.`);
                    return { success: true, message: `Skipped invite to profile ${profile.id} due to missing email`, errors: null };
                }
                
                if(inviteResult.error === 'alreadyInvited'){
                    this.logger.warn(`Test: Skipped invite to profile ${profile.id} - already invited recently.`);
                    
                    // Check if invitation record already exists
                    try {
                        const existsAlready = await invitationExists(profile.id, this.mediaAccountId);
                        if (!existsAlready) {
                            // Record doesn't exist, create one without an inviteId from Unipile
                            await createInvitation(
                                `already-invited-${profile.id}`, 
                                profile.id, 
                                this.mediaAccountId
                            );
                            this.logger.info(`Test: Created invitation record for already-invited profile ${profile.id}`, {
                                invitedUserId: profile.id,
                                note: 'Previously invited - recorded for tracking'
                            });
                        } else {
                            this.logger.info(`Test: Invitation record already exists for profile ${profile.id}, skipping creation`);
                        }
                    } catch (inviteDbError) {
                        this.logger.error('Test: Error managing invitation record for already-invited profile', {
                            error: inviteDbError.message,
                            profileId: profile.id
                        });
                    }
                    
                    // When we get "already invited", LinkedIn is rate limiting
                    // Pause the worker to avoid hitting rate limits on next attempt
                    this.logger.warn('Test: Pausing worker after "already invited" error to avoid rate limiting', {
                        profileId: profile.id
                    });
                    this.pause();
                    return { success: true, message: 'Test: Worker paused after already-invited response', errors: null };
                }
                
                if(inviteResult.error && inviteResult.error !== 'emailMissing' && inviteResult.error !== 'alreadyInvited'){
                    this.logger.error(`Error sending LinkedIn invite to profile ${profile.id}: ${inviteResult.error.message || inviteResult.error}`);
                    
                    // Check if error is non-retryable and pause worker
                    if(typeof inviteResult.error === 'object' && inviteResult.error.isRetryable === false){
                        this.logger.error('Non-retryable error detected - pausing worker', {
                            profileId: profile.id,
                            status: inviteResult.error.status,
                            type: inviteResult.error.type,
                            message: inviteResult.error.message,
                            shouldReauth: inviteResult.error.shouldReauth,
                            shouldPause: inviteResult.error.shouldPause
                        });
                        this.pause();
                        return { success: false, message: 'Worker paused due to non-retryable error', error: inviteResult.error };
                    }
                    
                    throw new Error(`Error sending LinkedIn invite to profile ${profile.id}: ${inviteResult.error.message || inviteResult.error}`);
                }
                
                // Log retry information if retries occurred
                if (inviteResult.retryCount > 0) {
                    this.logger.info(`Test: Successfully sent LinkedIn invite to profile ${profile.id} (after ${inviteResult.retryCount} retries)`);
                } else {
                    this.logger.info(`Test: Successfully sent LinkedIn invite to profile ${profile.id}`);
                }

                // Create invitation record in database
                try {
                    await createInvitation(inviteResult.response.invitation_id, profile.id, this.mediaAccountId);
                    this.logger.info(`Test: Created invitation record for profile ${profile.id}`, {
                        inviteId: inviteResult.response.invitation_id,
                        invitedUserId: profile.id
                    });
                } catch (inviteDbError) {
                    this.logger.error('Test: Error creating invitation record in database', {
                        error: inviteDbError.message,
                        profileId: profile.id,
                        inviteId: inviteResult.response.invitation_id
                    });
                    // Don't throw - invitation was sent successfully, just logging failed
                }

                // Update send API call count (only count successful calls)
                let send_calls_made_day = sendApi.calls_made_day + 1;
                let send_calls_made_week = sendApi.calls_made_week + 1;
                let send_calls_made_month = sendApi.calls_made_month + 1;
                await this.sqlite.helpers.updateApiLimit(
                    sendApi.id, 
                    sendApi.limit_day, 
                    sendApi.limit_week,
                    sendApi.limit_month,
                    sendApi.limit_set_day,
                    sendApi.limit_set_week,
                    sendApi.limit_set_month,
                    sendApi.delay_min,
                    sendApi.delay_max,
                    sendApi.priority,
                    sendApi.week_constraint,
                    sendApi.day_constraint,
                    sendApi.active,
                    send_calls_made_day, 
                    send_calls_made_week,
                    send_calls_made_month
                );

        this.logger.info('LinkedIn invitation sending completed successfully');
        
        return { success: true, message: 'LinkedIn invitations sent successfully', errors: null };

    } catch (error) {
        this.logger.error('LinkedIn invitation sending error:', {
            message: error.message,
            stack: error.stack,
            searchAPI: searchAPI ? {
                id: searchAPI.id,
                calls_made_day: searchAPI.calls_made_day,
                calls_made_week: searchAPI.calls_made_week,
                limit_day: searchAPI.limit_day,
                limit_week: searchAPI.limit_week
            } : 'not_loaded',
            sendApi: sendApi ? {
                id: sendApi.id,
                calls_made_day: sendApi.calls_made_day,
                calls_made_week: sendApi.calls_made_week,
                limit_day: sendApi.limit_day,
                limit_week: sendApi.limit_week
            } : 'not_loaded'
        });
        throw error;
    }
}

module.exports = { inviteTest}