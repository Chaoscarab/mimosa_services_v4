let {remainingCheck} = require('./jobUtilities/remainingCheck');
const { rawQuery, readRecord, updateRecord } = require('../../../utilities/database/postgres/queries/CorePgCRUD');
const {createInvitation, invitationExists} = require('../../../utilities/database/postgres/inviteDbManagement/inviteCrud');
const { getActiveSNInviteSequence } = require('../../../utilities/database/postgres/query_builders/queryBuilder');
const { performLinkedinSearch } = require('../fetch_requests/performSNLinkedinSearch');
const {sendInvitation} = require('../fetch_requests/sendInvitation');
const { testReport } = require('../../../utilities/reporting/testReport');
const { getSNPeopleSearchFormById } = require('./jobUtilities/getSNPeopleSearchForm');
/**
 * Clean first name by removing common prefixes (Dr., Mr., Mrs., Ms., Prof., etc.)
 * @param {string} firstName - The first name to clean
 * @returns {string} - Cleaned first name
 */
function cleanFirstName(firstName) {
    if (!firstName || typeof firstName !== 'string') {
        return '';
    }
    
    // Remove common prefixes (case-insensitive)
    const prefixes = ['dr.', 'dr', 'mr.', 'mr', 'mrs.', 'mrs', 'ms.', 'ms', 'prof.', 'prof', 'sir', 'dame', 'rev.', 'rev'];
    let cleaned = firstName.trim();
    
    for (const prefix of prefixes) {
        const regex = new RegExp(`^${prefix}\\s*`, 'i');
        cleaned = cleaned.replace(regex, '');
    }
    
    return cleaned.trim();
}

/**
 * Personalize message by replacing first_name placeholder with actual first name
 * @param {string} messageTemplate - The message template with first_name placeholder
 * @param {string} firstName - The first name to insert
 * @returns {string} - Personalized message
 */
function personalizeMessage(messageTemplate, firstName) {
    if (!messageTemplate) {
        return '';
    }
    
    const cleanedFirstName = cleanFirstName(firstName);
    
    // Replace first_name placeholder (case-insensitive)
    return messageTemplate.replace(/first_name/gi, cleanedFirstName);
}

//"This invitation requires the user's email address." status:400 type "emailMissing" shares invalid parameters

async function sendLISNInvites () {
    
    //logic to get linkedin search id based on type
    
    let searchAPI = null; // Declare outside try block to avoid reference errors
    let sendApi = null;
    let cursor = null;

    
    try{

        // Get API limits for creating posts
        sendApi = await this.getApiMethod('LINKEDIN_SALES_NAVIGATOR_MESSAGE');
        let sendApiCheck = remainingCheck(sendApi);

        if(!sendApiCheck.canCall){
            this.apiLimitReachedCleanup('LINKEDIN_SALES_NAVIGATOR_MESSAGE');
        }


        searchAPI = await this.getApiMethod('LINKEDIN_SALES_NAVIGATOR_SEARCH')
        let searchApiCheck = remainingCheck(searchAPI);

        if(!searchApiCheck.canCall){
            this.apiLimitReachedCleanup('LINKEDIN_SALES_NAVIGATOR_SEARCH');
        }
 
        // Get scheduled posts for today
        let joinedDataQuery = getActiveSNInviteSequence(this.mediaAccountId);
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
        
        let savedFormResult = await getSNPeopleSearchFormById(activeInviteSequence.peopleSearchId, this.logger);
        if(!savedFormResult || !savedFormResult.success || !savedFormResult.form){
            this.logger.info('No saved form found for invite sequence', {peopleSearchId: activeInviteSequence.peopleSearchId});
            return { success: true, message: 'No saved form found for invite sequence', errors: null };
        }
        let savedForm = savedFormResult.form;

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
        let mappedForm = savedFormResult.form;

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


                searchAPI = await this.getApiMethod('LINKEDIN_SALES_NAVIGATOR_SEARCH');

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
                        this.pause("Worker paused due to non-retryable error");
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
                    await updateRecord('snpeoplesearch', savedForm.id, { cursor: cursor }, this.logger);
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
                    this.apiLimitReachedCleanup('LINKEDIN_SALES_NAVIGATOR_SEARCH');
                    break;
                }


                
                // Filter profiles based on API response fields
                // Filter out:
                // 1. Profiles with pending_invitation: true (already invited)
                // 2. Profiles with network_distance: 'OUT_OF_NETWORK' (cannot invite)
                // 3. Profiles with network_distance: 'DISTANCE_1' (already connected)
                // 4. DISTANCE_3 profiles without open_profile (require email for connection request)
                const profilesToInvite = searchResults.response.items.filter(item => {
                    // Filter out profiles with pending invitations
                    if (item.pending_invitation === true) {
                        return false;
                    }
                    
                    // Filter out OUT_OF_NETWORK profiles (cannot send invitations)
                    if (item.network_distance === 'OUT_OF_NETWORK') {
                        return false;
                    }
                    
                    // Filter out DISTANCE_1 profiles (already connected)
                    if (item.network_distance === 'DISTANCE_1') {
                        return false;
                    }
                    
                    // Filter out DISTANCE_3 profiles without open_profile (require email)
                    if (item.network_distance === 'DISTANCE_3' && item.open_profile !== true) {
                        return false;
                    }
                    
                    return true;
                });
                
                // Detailed breakdown of filtered profiles
                const pendingInviteProfiles = searchResults.response.items.filter(item => item.pending_invitation === true);
                const outOfNetworkProfiles = searchResults.response.items.filter(item => item.network_distance === 'OUT_OF_NETWORK');
                const alreadyConnectedProfiles = searchResults.response.items.filter(item => item.network_distance === 'DISTANCE_1');
                const emailRequiredProfiles = searchResults.response.items.filter(item => item.network_distance === 'DISTANCE_3' && item.open_profile !== true);
                
                this.logger.info('Filtered profiles for invitations', {
                    mediaAccountId: this.mediaAccountId,
                    totalProfiles: searchResults.response.items.length,
                    pendingInvitationsCount: pendingInviteProfiles.length,
                    pendingInviteSample: pendingInviteProfiles.slice(0, 3).map(p => p.id),
                    outOfNetworkCount: outOfNetworkProfiles.length,
                    outOfNetworkSample: outOfNetworkProfiles.slice(0, 3).map(p => p.id),
                    alreadyConnectedCount: alreadyConnectedProfiles.length,
                    alreadyConnectedSample: alreadyConnectedProfiles.slice(0, 3).map(p => p.id),
                    emailRequiredCount: emailRequiredProfiles.length,
                    emailRequiredSample: emailRequiredProfiles.slice(0, 3).map(p => ({ id: p.id, distance: p.network_distance, open_profile: p.open_profile })),
                    profilesToInvite: profilesToInvite.length,
                    removed: searchResults.response.items.length - profilesToInvite.length
                });
                
                let i = 0;
                const maxInvites = Math.min(this.currentTask.calls, profilesToInvite.length);
                while(i < maxInvites){

                    let profile = profilesToInvite[i];
                    
                    // Sanity check: verify this profile wasn't somehow in the filtered list
                    const shouldBeFiltered = profile.pending_invitation === true || 
                        profile.network_distance === 'OUT_OF_NETWORK' || 
                        profile.network_distance === 'DISTANCE_1' ||
                        (profile.network_distance === 'DISTANCE_3' && profile.open_profile !== true);
                    if(shouldBeFiltered){
                        this.logger.error('CRITICAL: Profile slipped through filter - PAUSING WORKER', {
                            profileId: profile.id,
                            profileName: profile.name,
                            pending_invitation: profile.pending_invitation,
                            network_distance: profile.network_distance,
                            open_profile: profile.open_profile,
                            shouldHaveBeenFiltered: true,
                            reason: 'Filter failed to exclude invalid profile'
                        });
                        this.pause('Profile filter failure detected');
                        throw new Error(`Invalid profile slipped through filter: ${profile.id} (distance: ${profile.network_distance})`);
                    }
                    
                    let inviteTimeoutPromise = this.timeoutHandler.createProcessorPromise(sendApi.delay_min, sendApi.delay_max);
                    let timeoutRes = await inviteTimeoutPromise;
                    
                    if(timeoutRes === 'interrupted'){
                        this.logger.warn('LinkedIn invite sending interrupted due to timeout');
                        return { success: false, message: 'LinkedIn invite sending interrupted due to timeout', errors: ['interrupted'] };
                    }

                    sendApi = await this.getApiMethod('LINKEDIN_SALES_NAVIGATOR_MESSAGE');
                    if(sendApi.calls_made_day >= sendApi.limit_day || sendApi.calls_made_week >= sendApi.limit_week){
                        this.logger.info('Send API limits reached during processing');
                        running = false;
                        break;
                    }

                    // Personalize the message with the profile's first name
                    const personalizedMessage = personalizeMessage(message.messageText, profile.first_name);
                    
                    this.logger.info('Sending personalized invite', {
                        profileId: profile.id,
                        profileName: profile.name,
                        firstName: profile.first_name,
                        cleanedFirstName: cleanFirstName(profile.first_name),
                        hasFirstNamePlaceholder: message.messageText.includes('first_name')
                    });

                    this.sendNotification(`Sending invite to ${profile.first_name ? profile.first_name + (profile.name ? ' (' + profile.name + ')' : '') : profile.name || 'unknown profile'}`);
                    let inviteResult = await sendInvitation({
                        provider_id: profile.id,
                        account_id: this.id,
                        user_email: profile.user_email || null,
                        message: personalizedMessage,
                        logger: this.logger
                    });
                    if(this.date){
                    testReport({ api: 'LINKEDIN_SALES_NAVIGATOR_MESSAGE', day: new Date().getDay(), newWeek: new Date().getDay() === 0? true : false, message: `Invite sent to profile ${profile.id}` });
                    }
                    
                    // Check for already_connected error (422 status, user is already 1st-degree connection)
                    // This should have been filtered out, so it's a critical error
                    if(inviteResult.error && typeof inviteResult.error === 'object' && 
                       inviteResult.error.type === 'errors/already_connected'){
                        this.logger.error('CRITICAL: Already-connected profile slipped through filter - PAUSING WORKER', {
                            profileId: profile.id,
                            profileName: profile.name,
                            status: inviteResult.error.status,
                            note: 'Profile is already a 1st-degree connection - should have been filtered',
                            debugInfo: {
                                network_distance: profile.network_distance,
                                shouldHaveBeenFiltered: true,
                                filterMissed: 'DISTANCE_1 profiles must be excluded'
                            },
                            fullInviteResult: inviteResult
                        });
                        this.pause('DISTANCE_1 profile was not filtered properly');
                        throw new Error(`Already-connected profile slipped through filter: ${profile.id}`);
                    }
                    
                    // Handle any other invitation sending errors - log and pause worker
                    if(inviteResult.error){
                        this.logger.error('Error sending LinkedIn invitation - PAUSING WORKER', {
                            error: inviteResult.error,
                            errorMessage: inviteResult.error.message || inviteResult.error,
                            profile: {
                                id: profile.id,
                                name: profile.name,
                                first_name: profile.first_name,
                                last_name: profile.last_name,
                                headline: profile.headline,
                                location: profile.location,
                                network_distance: profile.network_distance,
                                pending_invitation: profile.pending_invitation,
                                open_profile: profile.open_profile,
                                premium: profile.premium,
                                public_profile_url: profile.public_profile_url
                            },
                            personalizedMessage: personalizedMessage,
                            fullInviteResult: inviteResult
                        });
                        
                        // Pause worker on invitation fetch error
                        this.pause('LinkedIn invitation sending fetch error');
                        
                        throw new Error(`Error sending LinkedIn invitation: ${JSON.stringify(inviteResult.error)}`);
                    }
                    
                    // Log retry information if retries occurred
                    if (inviteResult.retryCount > 0) {
                        this.logger.info(`Successfully sent LinkedIn invite to profile ${profile.id} (after ${inviteResult.retryCount} retries)`);
                    } else {
                        this.logger.info(`Successfully sent LinkedIn invite to profile ${profile.id}`);
                    }

                    // Create invitation record in database
                    try {
                        await createInvitation(inviteResult.response.invitation_id, profile.id, this.mediaAccountId);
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
                    if(send_calls_made_day >= sendApi.limit_day || send_calls_made_week >= sendApi.limit_week || 
                       (sendApi.limit_month && send_calls_made_month >= sendApi.limit_month)){
                        this.logger.info('Send API limits reached after update');
                        running = false;
                        this.apiLimitReachedCleanup('LINKEDIN_SALES_NAVIGATOR_MESSAGE');
                        break;
                    }
                    
                }
                
                // At end of loop, check if cursor is present in search results response
                // If cursor present, repeat search with cursor in next iteration
                // Otherwise set isCompleted to true
                if(!searchResults.response.cursor){
                    this.logger.info('No cursor in search results, pagination exhausted - marking as complete');
                    running = false;
                    await updateRecord('snpeoplesearch', savedForm.id, { formState: "exhausted" }, this.logger);
                    await updateRecord("snpeoplesearch_connectionmessage", activeInviteSequence.id, { isCompleted: true }, this.logger);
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

module.exports = { sendLISNInvites}