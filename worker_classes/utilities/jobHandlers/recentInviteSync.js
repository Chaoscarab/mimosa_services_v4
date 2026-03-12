const config = require('@config');
const { getRecievedInvites } = require('../fetch_requests/getRecievedInvites');
const { getSentInvites } = require('../fetch_requests/getSentInvites'); 
const { readRecord, updateRecord, createRecord, deleteRecord  } = require('../../../utilities/database/postgres/queries/CorePgCRUD');
const { batchCreateInvitations } = require('../../../utilities/database/postgres/inviteDbManagement/inviteCrud');
const { remainingCheck } = require('./jobUtilities/remainingCheck');


async function recentInviteSync () {
 
    
    try{
        //get media account details
        const mediaAccount = await readRecord(
            'MediaAccount', 
            { id: this.mediaAccountId },
            this.logger
        );
        // Validate media account exists and extract if array
        let accountData = mediaAccount.data;  // Extract the data array from the response
        if (Array.isArray(accountData) && accountData.length > 0) {
            accountData = accountData[0];
        } else if (!accountData || (Array.isArray(accountData) && accountData.length === 0)) {
            this.logger.warn('Media account not found', { accountId: this.mediaAccountId });
            return { success: false, message: 'Media account not found' };
        }
        
        this.logger.info('Media account loaded', {
            mediaAccountId: this.mediaAccountId,
            invitesSentSynced: accountData.invitesSentSynced,
            invitesReceivedSynced: accountData.invitesReceivedSynced,
            accountDataKeys: Object.keys(accountData)
        });
        
        //get saved invites
        let invitesResult = await readRecord(
            'Invitation', 
            { mediaAccountId: this.mediaAccountId },
            this.logger
        );
        // Extract last 10 and ensure it's a valid array
        let lastTenInvites = [];
        let youngestInviteDate = null;
        if (invitesResult && invitesResult.data && Array.isArray(invitesResult.data)) {
            // Sort by createdAt descending and take first 10
            lastTenInvites = invitesResult.data
                .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
                .slice(0, 10);
            
            // Get the youngest (most recent) invite date for comparison
            if (lastTenInvites.length > 0) {
                youngestInviteDate = new Date(lastTenInvites[0].createdAt);
                this.logger.info('Most recent invite found', {
                    inviteId: lastTenInvites[0].inviteId,
                    createdAt: lastTenInvites[0].createdAt,
                    youngestInviteDate: youngestInviteDate.toISOString()
                });
            }
        } else {
            this.logger.info('No previous invites found, this appears to be initial sync');
            lastTenInvites = []; // Default to empty array for duplicate detection
        }

        //get sent cursor outside of loop since this only needs to be called once
        let sentCursorRow = await readRecord(
            'Cursor', 
            { mediaAccountId: this.mediaAccountId,
                type: 'start_sent_invites'
                },
            this.logger
        );
        // Ensure sentCursorRow is a valid array
        if (!sentCursorRow || !Array.isArray(sentCursorRow)) {
            sentCursorRow = [];
        }
        let newSentCursor = null;

        let sentLooping = false;

        if(accountData.invitesSentSynced === true){
            sentLooping = true;
        }

        this.logger.info('Sent invites loop condition', {
            invitesSentSynced: accountData.invitesSentSynced,
            sentLooping,
            hasSentCursor: sentCursorRow.length > 0
        });

        while(sentLooping){
            let sentInviteApiCheck = await this.getApiMethod('LINKEDIN_GET_SENT_INVITES');
            let sentCheck = remainingCheck(sentInviteApiCheck);
            
            this.logger.info('Sent invites API check', {
                apiLabel: 'LINKEDIN_GET_SENT_INVITES',
                canCall: sentCheck.canCall,
                calls_made_day: sentInviteApiCheck.calls_made_day,
                limit_day: sentInviteApiCheck.limit_day,
                calls_made_week: sentInviteApiCheck.calls_made_week,
                limit_week: sentInviteApiCheck.limit_week
            });
            
            if(!sentCheck.canCall){
                this.logger.warn('API limits exceeded for sent invites sync', {
                    workerId: this.id,
                    apiLabel: 'LINKEDIN_GET_SENT_INVITES'
                });
                // Save cursor progress if we have it
                if(newSentCursor){
                    if(sentCursorRow.length > 0){
                        await updateRecord(
                            'Cursor',
                            sentCursorRow[0].id,
                            { cursor: newSentCursor },
                            this.logger
                        );
                    }else{
                        await createRecord(
                            'Cursor',
                            {
                                mediaAccountId: this.mediaAccountId,
                                type: 'start_sent_invites',
                                cursor: newSentCursor
                            },
                            this.logger
                        );
                    }
                }
                sentLooping = false;
                break; // Exit loop completely - don't wait timeout when limits exceeded
             }
            //we have the cursor, and we know we can make the call so we initate the promise, wait for it to resolve then call it
            let timeoutPromise = this.timeoutHandler.createProcessorPromise(sentInviteApiCheck.delay_min, sentInviteApiCheck.delay_max);
            let timeoutRes = await timeoutPromise;

            if(timeoutRes === 'interrupted'){
                this.logger.warn('Sent invites sync interrupted during delay wait');
                if(newSentCursor){
                    if(sentCursorRow.length > 0){
                        //update existing cursor record
                        await updateRecord(
                            'Cursor',
                            sentCursorRow[0].id,
                            { cursor: newSentCursor },
                            this.logger
                        );
                    }else{
                        //create new cursor record
                        await createRecord(
                            'Cursor',
                            {
                                mediaAccountId: this.mediaAccountId,
                                type: 'start_sent_invites',
                                cursor: newSentCursor
                            },
                            this.logger
                        );
                    }
                }
                return { success: false, message: 'Interrupted' };
            }

            this.sendNotification('Syncing sent invitations');
            const getSentInvitesResult =  await getSentInvites(this.id, sentCursorRow.length > 0 ? sentCursorRow[0].cursor : null, this.logger);
            // Validate API response exists before accessing properties
            if (!getSentInvitesResult || !getSentInvitesResult.response) {
                this.logger.error('Invalid API response from getSentInvites - response is null/undefined', {
                    hasResult: !!getSentInvitesResult,
                    error: getSentInvitesResult?.error
                });
                sentLooping = false;
                continue; // Skip rest of loop - don't access null response
            }
            this.logger.info('Fetched sent invites from API', {
                mediaAccountId: this.mediaAccountId,
                cursor: sentCursorRow.length > 0 ? sentCursorRow[0].cursor : null,
                itemsCount: getSentInvitesResult.response?.items?.length || 0,
                hasCursor: !!getSentInvitesResult.response?.cursor,
                functionCall: 'recentInviteSync - getSentInvites'
            });

            // Update API call counts (always increment since API call was made)
            let sent_calls_made_day = sentInviteApiCheck.calls_made_day + 1;
            let sent_calls_made_week = sentInviteApiCheck.calls_made_week + 1;
            let sent_calls_made_month = sentInviteApiCheck.calls_made_month + 1;

            await this.sqlite.helpers.updateApiLimit(
                sentInviteApiCheck.id, 
                sentInviteApiCheck.limit_day, 
                sentInviteApiCheck.limit_week,
                sentInviteApiCheck.limit_month,
                sentInviteApiCheck.limit_set_day,
                sentInviteApiCheck.limit_set_week,
                sentInviteApiCheck.limit_set_month,
                sentInviteApiCheck.delay_min,
                sentInviteApiCheck.delay_max,
                sentInviteApiCheck.priority,
                sentInviteApiCheck.week_constraint,
                sentInviteApiCheck.day_constraint,
                sentInviteApiCheck.active,
                sent_calls_made_day, 
                sent_calls_made_week,
                sent_calls_made_month
            );

            // Check if any results are already in lastTenInvites (stop when we reach recently synced data)
            let hasExistingInvites = false;
            if (lastTenInvites && getSentInvitesResult.response?.items && getSentInvitesResult.response.items.length > 0) {
                const lastTenInviteIds = lastTenInvites.map(invite => invite.inviteId);
                hasExistingInvites = getSentInvitesResult.response.items.some(item => lastTenInviteIds.includes(item.id));
                if (hasExistingInvites) {
                    this.logger.info('Found existing invites in sent results - reached recently synced data, exiting');
                    // Delete cursor since sync is complete
                    if(sentCursorRow.length > 0){
                        await deleteRecord('Cursor', sentCursorRow[0].id, this.logger);
                    }
                    sentLooping = false;
                }
            }

            newSentCursor = getSentInvitesResult.cursor;

            // Batch create invitations from API response (batchCreateInvitations handles duplicates via ON CONFLICT)
            if (getSentInvitesResult.response?.items && getSentInvitesResult.response.items.length > 0) {
                const invitationsToCreate = getSentInvitesResult.response.items.map(item => ({
                    inviteId: item.id,
                    invitedUserId: item.invited_user_id,
                    mediaAccountId: this.mediaAccountId
                }));

                try {
                    const createdInvitations = await batchCreateInvitations(invitationsToCreate);
                    this.logger.info('Batch created sent invitations', {
                        count: createdInvitations.length,
                        mediaAccountId: this.mediaAccountId
                    });
                    
                    // Check if we need to increment API counters for manually sent invites
                    // Only increment if the youngest invite before insertion was from today
                    if (youngestInviteDate && createdInvitations.length > 0) {
                        const today = this.date ? new Date(this.date) : new Date();
                        today.setHours(0, 0, 0, 0);
                        const youngestDate = new Date(youngestInviteDate);
                        youngestDate.setHours(0, 0, 0, 0);
                        
                        if (youngestDate.getTime() === today.getTime()) {
                            // Count how many of the new invites are from today
                            const todayInvitesCount = createdInvitations.filter(inv => {
                                const invDate = new Date(inv.createdAt);
                                invDate.setHours(0, 0, 0, 0);
                                return invDate.getTime() === today.getTime();
                            }).length;
                            
                            if (todayInvitesCount > 0) {
                                this.logger.info('Detected manually sent invites while worker was paused', {
                                    count: todayInvitesCount,
                                    youngestInviteDate: youngestInviteDate.toISOString(),
                                    today: today.toISOString()
                                });
                                
                                // Increment both classic and Sales Navigator invite APIs
                                const classicApi = await this.getApiMethod('LINKEDIN_INVITE_CLASSIC');
                                const snApi = await this.getApiMethod('LINKEDIN_SALES_NAVIGATOR_MESSAGE');
                                
                                // Update classic invite API counter
                                await this.sqlite.helpers.updateApiLimit(
                                    classicApi.id,
                                    classicApi.limit_day,
                                    classicApi.limit_week,
                                    classicApi.limit_month,
                                    classicApi.limit_set_day,
                                    classicApi.limit_set_week,
                                    classicApi.limit_set_month,
                                    classicApi.delay_min,
                                    classicApi.delay_max,
                                    classicApi.priority,
                                    classicApi.week_constraint,
                                    classicApi.day_constraint,
                                    classicApi.active,
                                    classicApi.calls_made_day + todayInvitesCount,
                                    classicApi.calls_made_week + todayInvitesCount,
                                    classicApi.calls_made_month + todayInvitesCount
                                );
                                
                                // Update Sales Navigator invite API counter
                                await this.sqlite.helpers.updateApiLimit(
                                    snApi.id,
                                    snApi.limit_day,
                                    snApi.limit_week,
                                    snApi.limit_month,
                                    snApi.limit_set_day,
                                    snApi.limit_set_week,
                                    snApi.limit_set_month,
                                    snApi.delay_min,
                                    snApi.delay_max,
                                    snApi.priority,
                                    snApi.week_constraint,
                                    snApi.day_constraint,
                                    snApi.active,
                                    snApi.calls_made_day + todayInvitesCount,
                                    snApi.calls_made_week + todayInvitesCount,
                                    snApi.calls_made_month + todayInvitesCount
                                );
                                
                                this.logger.info('Incremented invite API counters for manual invites', {
                                    increment: todayInvitesCount,
                                    classicApi: 'LINKEDIN_INVITE_CLASSIC',
                                    snApi: 'LINKEDIN_SALES_NAVIGATOR_MESSAGE'
                                });
                            }
                        }
                    }
                } catch (error) {
                    this.logger.error('Error batch creating sent invitations', {
                        error: error.message,
                        mediaAccountId: this.mediaAccountId
                    });


                    throw error;
                }
            }

            if(!newSentCursor){
                this.logger.info('No more sent invites to fetch - cursor is null, deleting cursor record');
                // Delete cursor since sync is complete (no more pages)
                if(sentCursorRow.length > 0){
                    await deleteRecord('Cursor', sentCursorRow[0].id, this.logger);
                }
                sentLooping = false;
            }
        }

        // ===== RECEIVED INVITES LOOP =====
        let receivedCursorRow = await readRecord(
            'Cursor', 
            { mediaAccountId: this.mediaAccountId, type: 'start_received_invites' },
            this.logger
        );
        // Ensure receivedCursorRow is a valid array
        if (!receivedCursorRow || !Array.isArray(receivedCursorRow)) {
            receivedCursorRow = [];
        }
        let newReceivedCursor = null;
        let receivedLooping = false;

        if(accountData.invitesReceivedSynced === true){
            receivedLooping = true;
        }

        this.logger.info('Received invites loop condition', {
            invitesReceivedSynced: accountData.invitesReceivedSynced,
            receivedLooping,
            hasReceivedCursor: receivedCursorRow.length > 0
        });

        while(receivedLooping){
            let receivedInviteApiCheck = await this.getApiMethod('LINKEDIN_GET_RECEIVED_INVITES');
            let receivedCheck = remainingCheck(receivedInviteApiCheck);
            
            this.logger.info('Received invites API check', {
                apiLabel: 'LINKEDIN_GET_RECEIVED_INVITES',
                canCall: receivedCheck.canCall,
                calls_made_day: receivedInviteApiCheck.calls_made_day,
                limit_day: receivedInviteApiCheck.limit_day,
                calls_made_week: receivedInviteApiCheck.calls_made_week,
                limit_week: receivedInviteApiCheck.limit_week
            });
            
            if(!receivedCheck.canCall){
                this.logger.warn('API limits exceeded for received invites sync', {
                    workerId: this.id,
                    apiLabel: 'LINKEDIN_GET_RECEIVED_INVITES'
                });
                // Save cursor progress if we have it
                if(newReceivedCursor){
                    if(receivedCursorRow.length > 0){
                        await updateRecord(
                            'Cursor',
                            receivedCursorRow[0].id,
                            { cursor: newReceivedCursor },
                            this.logger
                        );
                    }else{
                        //create new cursor record
                        await createRecord(
                            'Cursor',
                            {
                                mediaAccountId: this.mediaAccountId,
                                type: 'start_received_invites',
                                cursor: newReceivedCursor
                            },
                            this.logger
                        );
                    }
                }
                receivedLooping = false;
                break; // Exit loop completely - don't wait timeout when limits exceeded
            }

            let timeoutPromise = this.timeoutHandler.createProcessorPromise(receivedInviteApiCheck.delay_min, receivedInviteApiCheck.delay_max);
            let timeoutRes = await timeoutPromise;

            if(timeoutRes === 'interrupted'){
                this.logger.warn('Received invites sync interrupted during delay wait');
                if(newReceivedCursor){
                    if(receivedCursorRow.length > 0){
                        //update existing cursor record
                        await updateRecord(
                            'Cursor',
                            receivedCursorRow[0].id,
                            { cursor: newReceivedCursor },
                            this.logger
                        );
                    }else{
                        //create new cursor record
                        await createRecord(
                            'Cursor',
                            {
                                mediaAccountId: this.mediaAccountId,
                                type: 'recent_received_invites',
                                cursor: newReceivedCursor
                            },
                            this.logger
                        );
                    }
                }
                return { success: false, message: 'Interrupted' };
            }

            this.sendNotification('Syncing received invitations');
            const getReceivedInvitesResult = await getRecievedInvites(this.id, receivedCursorRow.length > 0 ? receivedCursorRow[0].cursor : null, this.logger);
            // Validate API response exists before accessing properties
            if (!getReceivedInvitesResult || !getReceivedInvitesResult.response) {
                this.logger.error('Invalid API response from getRecievedInvites - response is null/undefined', {
                    hasResult: !!getReceivedInvitesResult,
                    error: getReceivedInvitesResult?.error
                });
                receivedLooping = false;
                continue; // Skip rest of loop - don't access null response
            }
            this.logger.info('Fetched received invites from API', {
                mediaAccountId: this.mediaAccountId,
                cursor: receivedCursorRow.length > 0 ? receivedCursorRow[0].cursor : null,
                itemsCount: getReceivedInvitesResult.response?.items?.length || 0,
                hasCursor: !!getReceivedInvitesResult.response?.cursor,
                functionCall: 'recentInviteSync - getReceivedInvites'
            });

            // Update API call counts (always increment since API call was made)
            let received_calls_made_day = receivedInviteApiCheck.calls_made_day + 1;
            let received_calls_made_week = receivedInviteApiCheck.calls_made_week + 1;
            let received_calls_made_month = receivedInviteApiCheck.calls_made_month + 1;

            await this.sqlite.helpers.updateApiLimit(
                receivedInviteApiCheck.id, 
                receivedInviteApiCheck.limit_day, 
                receivedInviteApiCheck.limit_week,
                receivedInviteApiCheck.limit_month,
                receivedInviteApiCheck.limit_set_day,
                receivedInviteApiCheck.limit_set_week,
                receivedInviteApiCheck.limit_set_month,
                receivedInviteApiCheck.delay_min,
                receivedInviteApiCheck.delay_max,
                receivedInviteApiCheck.priority,
                receivedInviteApiCheck.week_constraint,
                receivedInviteApiCheck.day_constraint,
                receivedInviteApiCheck.active,
                received_calls_made_day, 
                received_calls_made_week,
                received_calls_made_month
            );

            // Check if any results are already in lastTenInvites (stop when we reach recently synced data)
            let hasExistingInvites = false;
            if (lastTenInvites && getReceivedInvitesResult.response?.items && getReceivedInvitesResult.response.items.length > 0) {
                const lastTenInviteIds = lastTenInvites.map(invite => invite.inviteId);
                hasExistingInvites = getReceivedInvitesResult.response.items.some(item => lastTenInviteIds.includes(item.id));
                if (hasExistingInvites) {
                    this.logger.info('Found existing invites in received results - reached recently synced data, exiting');
                    // Delete cursor since sync is complete
                    if(receivedCursorRow.length > 0){
                        await deleteRecord('Cursor', receivedCursorRow[0].id, this.logger);
                    }
                    receivedLooping = false;
                }
            }

            newReceivedCursor = getReceivedInvitesResult.cursor;

            // Batch create invitations from API response (batchCreateInvitations handles duplicates via ON CONFLICT)
            if (getReceivedInvitesResult.response?.items && getReceivedInvitesResult.response.items.length > 0) {
                const invitationsToCreate = getReceivedInvitesResult.response.items.map(item => ({
                    inviteId: item.id,
                    invitedUserId: item.inviter.inviter_id,
                    mediaAccountId: this.mediaAccountId
                }));

                try {
                    const createdInvitations = await batchCreateInvitations(invitationsToCreate);
                    this.logger.info('Batch created received invitations', {
                        count: createdInvitations.length,
                        mediaAccountId: this.mediaAccountId
                    });
                } catch (error) {
                    this.logger.error('Error batch creating received invitations', {
                        error: error.message,
                        mediaAccountId: this.mediaAccountId
                    });
                    throw error;
                }
            }

            if(!newReceivedCursor){
                this.logger.info('No more received invites to fetch - cursor is null, deleting cursor record');
                // Delete cursor since sync is complete (no more pages)
                if(receivedCursorRow.length > 0){
                    await deleteRecord('Cursor', receivedCursorRow[0].id, this.logger);
                }
                receivedLooping = false;
            }
        }

        return { success: true, message: 'Invite sync completed' };

    }catch (error) {
        this.logger.error('Error during invite sync', { error: error.message, stack: error.stack });
        return { success: false, message: 'Error during invite sync', 
            errors: [error.message] };
    }
}
module.exports = { recentInviteSync }
