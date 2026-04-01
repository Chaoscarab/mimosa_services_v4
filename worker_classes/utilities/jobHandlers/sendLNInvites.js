let {remainingCheck} = require('./jobUtilities/remainingCheck');
const { rawQuery, readRecord, updateRecord } = require('../../../utilities/database/postgres/queries/CorePgCRUD');
const {checkExistingInvitations, createInvitation, invitationExists} = require('../../../utilities/database/postgres/inviteDbManagement/inviteCrud');
const { getActiveInviteSequence } = require('../../../utilities/database/postgres/query_builders/queryBuilder');
const {formMap} = require('./jobUtilities/formMap');
const { performLinkedinSearch } = require('../fetch_requests/performLinkedinSearch');
const {sendInvitation} = require('../fetch_requests/sendInvitation');
const { testReport } = require('../../../utilities/reporting/testReport');

//"This invitation requires the user's email address." status:400 type "emailMissing" shares invalid parameters

async function sendLNInvites () {
    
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

      

        let running = true;

        while(running){
                // Perform LinkedIn search
                if(this.currentTask.calls <= 0){
                    this.logger.info('Invite sending calls limit reached for current task');
                    break;
                }


                searchAPI = await this.getApiMethod('LINKEDIN_CLASSIC_PEOPLE_SEARCH');

                if(searchAPI.calls_made_day >= searchAPI.limit_day || searchAPI.calls_made_week >= searchAPI.limit_week){
                    this.logger.info('Search API limits reached during processing');
                    break;
                }

                let timeoutPromise = this.timeoutHandler.createProcessorPromise(searchAPI.delay_min, searchAPI.delay_max);
                let timeoutRes = await timeoutPromise;

                
                if(timeoutRes === 'interrupted'){
                    this.logger.warn('LinkedIn search interrupted due to timeout');
                    return { success: false, message: 'LinkedIn search interrupted due to timeout', errors: ['interrupted'] };
                }

                if(!cursor && mappedForm.cursor){
                     cursor = mappedForm.cursor;
                }
                this.sendNotification(`Searching for profiles using "${savedForm.name || 'campaign search'}"`);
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

                if(calls_made_day >= searchAPI.limit_day || calls_made_week >= searchAPI.limit_week || 
                   (searchAPI.limit_month && calls_made_month >= searchAPI.limit_month)){
                    this.logger.info('Search API limits reached after update');
                    this.apiLimitReachedCleanup('LINKEDIN_CLASSIC_PEOPLE_SEARCH');
                    break;
                }


                
                let userIdArr = searchResults.response.items.map(item => item.id);
                
                this.logger.info('Pre-filter profile IDs from search', {
                    mediaAccountId: this.mediaAccountId,
                    count: userIdArr.length,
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
                
                this.logger.info('Database query returned existing invites', {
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
                
                this.logger.info('Filtered profiles for invitations', {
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
                
                let i = 0;
                const maxInvites = Math.min(this.currentTask.calls, profilesToInvite.length);
                while(i < maxInvites){

                    let profile = profilesToInvite[i];
                    
                    // Sanity check: verify this profile wasn't somehow in the filtered list
                    if(existingInviteIds.includes(profile.id)){
                        this.logger.warn('CRITICAL: Profile slipped through filter despite being in existing invitations', {
                            profileId: profile.id,
                            shouldHaveBeenFiltered: true
                        });
                        i++;
                        continue;
                    }
                    
                    let inviteTimeoutPromise = this.timeoutHandler.createProcessorPromise(sendApi.delay_min, sendApi.delay_max);
                    let timeoutRes = await inviteTimeoutPromise;
                    
                    if(timeoutRes === 'interrupted'){
                        this.logger.warn('LinkedIn invite sending interrupted due to timeout');
                        return { success: false, message: 'LinkedIn invite sending interrupted due to timeout', errors: ['interrupted'] };
                    }

                    sendApi = await this.getApiMethod('LINKEDIN_INVITE_CLASSIC');
                    if(sendApi.calls_made_day >= sendApi.limit_day || sendApi.calls_made_week >= sendApi.limit_week){
                        this.logger.info('Send API limits reached during processing');
                        running = false;
                        break;
                    }

                    this.sendNotification(`Sending invite to ${profile.name || 'unknown profile'}`);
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
                        this.logger.warn(`Skipping invite to profile ${profile.id} due to missing email address.`);
                        i++; // Increment loop counter to move to next profile
                        continue;
                    }
                    
                    // Check for already_connected error (422 status, user is already 1st-degree connection)
                    if(inviteResult.error && typeof inviteResult.error === 'object' && 
                       inviteResult.error.type === 'errors/already_connected'){
                        this.logger.warn(`Skipping invite to profile ${profile.id} - already connected (1st degree).`, {
                            profileId: profile.id,
                            profileName: profile.name,
                            status: inviteResult.error.status,
                            note: 'Profile is already a 1st-degree connection'
                        });
                        i++; // Increment loop counter to move to next profile
                        continue;
                    }
                    
                    if(inviteResult.error === 'alreadyInvited'){
                        this.logger.warn(`Skipping invite to profile ${profile.id} - already invited recently.`);
                        
                        // This profile passed the filter but Unipile says it's already invited
                        // This means it was invited externally (via LinkedIn web)
                        // Check if we have a record for it, if not create one
                        try {
                            const existsAlready = await invitationExists(profile.id, this.mediaAccountId);
                            if (!existsAlready) {
                                // Create record for externally-sent invitation
                                await createInvitation(
                                    `already-invited-${profile.id}`, 
                                    profile.id, 
                                    this.mediaAccountId,
                                    { invitedUserName: profile.name || null, connectionMessageId: message.id || null }
                                );
                                this.logger.info(`Created invitation record for externally-invited profile ${profile.id}`, {
                                    invitedUserId: profile.id,
                                    source: 'external',
                                    note: 'Invitation sent outside the application'
                                });
                            } else {
                                this.logger.warn(`Invitation record already exists for profile ${profile.id}, this should have been filtered earlier`, {
                                    profileId: profile.id,
                                    filteringIssue: true
                                });
                            }
                        } catch (inviteDbError) {
                            this.logger.error('Error managing invitation record for already-invited profile', {
                                error: inviteDbError.message,
                                profileId: profile.id
                            });
                        }
                        
                        // When we get "already invited", LinkedIn is rate limiting
                        // Pause the worker to avoid hitting rate limits on next attempt
                        this.logger.warn('Pausing worker after "already invited" error to avoid rate limiting', {
                            profileId: profile.id
                        });
                        this.pause();
                        return { success: true, message: 'Worker paused after already-invited response', errors: null };
                    }
                    
                    if(inviteResult.error && inviteResult.error !== 'emailMissing' && inviteResult.error !== 'alreadyInvited' &&
                       !(inviteResult.error.type === 'errors/already_connected')){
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
                        this.logger.info(`Successfully sent LinkedIn invite to profile ${profile.id} (after ${inviteResult.retryCount} retries)`);
                    } else {
                        this.logger.info(`Successfully sent LinkedIn invite to profile ${profile.id}`);
                    }

                    // Create invitation record in database
                    try {
                        await createInvitation(inviteResult.response.invitation_id, profile.id, this.mediaAccountId, {
                            invitedUserName: profile.name || null,
                            connectionMessageId: message.id || null
                        });
                        this.logger.info(`Created invitation record for profile ${profile.id}`, {
                            inviteId: inviteResult.response.invitation_id,
                            invitedUserId: profile.id
                        });
                    } catch (inviteDbError) {
                        this.logger.error('Error creating invitation record in database', {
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
                    this.currentTask.calls --;
                    i++; // Increment loop counter
                    if(send_calls_made_day >= sendApi.limit_day || send_calls_made_week >= sendApi.limit_week || send_calls_made_month >= sendApi.limit_month){
                        this.logger.info('Send API limits reached after update');
                        running = false;
                        this.apiLimitReachedCleanup('LINKEDIN_INVITE_CLASSIC');
                        break;
                    }
                    
                }
                
                // At end of loop, check if cursor is present in search results response
                // If cursor present, repeat search with cursor in next iteration
                // Otherwise set isCompleted to true
                if(!searchResults.response.cursor){
                    this.logger.info('No cursor in search results, pagination exhausted - marking as complete');
                    running = false;
                    await updateRecord('cpeoplesearch', savedForm.id, { formState: "exhausted" }, this.logger);
                    await updateRecord("cpeoplesearch_connectionmessage", activeInviteSequence.id, { isCompleted: true }, this.logger);
                    break;
                } else {
                    this.logger.info('Cursor present in search results, will continue pagination in next iteration', {cursor: searchResults.response.cursor});
                }
        }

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

module.exports = { sendLNInvites}