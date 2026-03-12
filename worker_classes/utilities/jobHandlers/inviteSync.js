const config = require('@config');
const { getRecievedInvites } = require('../fetch_requests/getRecievedInvites');
const { getSentInvites } = require('../fetch_requests/getSentInvites'); 
const { readRecord, updateRecord, createRecord  } = require('../../../utilities/database/postgres/queries/CorePgCRUD');
const { batchCreateInvitations } = require('../../../utilities/database/postgres/inviteDbManagement/inviteCrud');
const {remainingCheck} = require('./jobUtilities/remainingCheck');


async function inviteSync () {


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
        
        // ===== SENT INVITES LOOP =====
        //get sent cursor outside of loop since this only needs to be called once
        let sentCursorRow = await readRecord(
            'Cursor', 
            { mediaAccountId: this.mediaAccountId,
                type: 'sent_invites'
                },
            this.logger
        );
        // Ensure sentCursorRow is a valid array
        sentCursorRow = sentCursorRow.data || [];  // Extract data array from response
        if (!sentCursorRow || !Array.isArray(sentCursorRow)) {
            sentCursorRow = [];
        }
        let newSentCursor = null;

        let sentLooping = false;

        if(accountData.invitesSentSynced !== true){
            sentLooping = true;
        }

        while(sentLooping){
            let sentInviteApiCheck = await this.getApiMethod('LINKEDIN_GET_SENT_INVITES');
            let sentCheck = remainingCheck(sentInviteApiCheck);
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
                                type: 'sent_invites',
                                cursor: newSentCursor
                            },
                            this.logger
                        );
                    }
                }
                sentLooping = false;
                break; // Exit loop completely - don't retry on API limit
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
                                type: 'sent_invites',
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
            this.logger.info('Fetched sent invites from API', {
                mediaAccountId: this.mediaAccountId,
                cursor: sentCursorRow.length > 0 ? sentCursorRow[0].cursor : null,
                itemsFetched: getSentInvitesResult.response,
                functionCall: 'InviteSync - getSentInvites'
            });
            // Update API call counts BEFORE validation (quota consumed regardless of response validity)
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

            // Validate API response AFTER counting
            if (!getSentInvitesResult) {
                this.logger.error('Invalid API response from getSentInvites - response is null/undefined');
                sentLooping = false;
                // Mark as synced since we attempted the full sync, even if this call failed
                await updateRecord("MediaAccount", this.mediaAccountId, { invitesSentSynced: true }, this.logger);
                continue; // Skip rest of loop - don't access null response
            }

            newSentCursor = getSentInvitesResult.cursor;

            // Batch create invitations from API response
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
                } catch (error) {
                    this.logger.error('Error batch creating sent invitations', {
                        error: error.message,
                        mediaAccountId: this.mediaAccountId
                    });


                    throw error;
                }
            } else {
                // No items returned - reached end of pagination
                sentLooping = false;
                 let results = await updateRecord("MediaAccount", this.mediaAccountId, { invitesSentSynced: true }, this.logger);
                 this.logger.info('Marked sent invites as synced for media account', results);
            }

            // If no cursor, we've reached the end
            if(!newSentCursor){
                sentLooping = false;
                 let results = await updateRecord("MediaAccount", this.mediaAccountId, { invitesSentSynced: true }, this.logger);
                 this.logger.info('Marked sent invites as synced for media account', results);
            }
        }
        
        // Mark sent invites as synced after attempting full sync
       

        // ===== RECEIVED INVITES LOOP =====
        let receivedCursorRow = await readRecord(
            'Cursor', 
            { mediaAccountId: this.mediaAccountId, type: 'received_invites' },
            this.logger
        );
        // Ensure receivedCursorRow is a valid array
        receivedCursorRow = receivedCursorRow.data || [];  // Extract data array from response
        if (!receivedCursorRow || !Array.isArray(receivedCursorRow)) {
            receivedCursorRow = [];
        }
        let newReceivedCursor = null;
        let receivedLooping = false;

        if(accountData.invitesReceivedSynced !== true){
            receivedLooping = true;
        }

        while(receivedLooping){
            let receivedInviteApiCheck = await this.getApiMethod('LINKEDIN_GET_RECEIVED_INVITES');
            let receivedCheck = remainingCheck(receivedInviteApiCheck);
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
                        await createRecord(
                            'Cursor',
                            {
                                mediaAccountId: this.mediaAccountId,
                                type: 'received_invites',
                                cursor: newReceivedCursor
                            },
                            this.logger
                        );
                    }
                }
                receivedLooping = false;
                break; // Exit loop completely - don't retry on API limit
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
                                type: 'received_invites',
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
            this.logger.info('Fetched received invites from API', {
                mediaAccountId: this.mediaAccountId,
                cursor: receivedCursorRow.length > 0 ? receivedCursorRow[0].cursor : null,
                itemsFetched: getReceivedInvitesResult.response,
                functionCall: 'InviteSync - getReceivedInvites'
            });
            // Update API call counts BEFORE validation (quota consumed regardless of response validity)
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

            // Validate API response AFTER counting
            if (!getReceivedInvitesResult) {
                this.logger.error('Invalid API response from getRecievedInvites - response is null/undefined');
                receivedLooping = false;
                continue; // Skip rest of loop - don't access null response
            }

            newReceivedCursor = getReceivedInvitesResult.cursor;

            // Batch create invitations from API response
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
            } else {
                // No items returned - reached end of pagination
                receivedLooping = false;
                let results = await updateRecord("MediaAccount", this.mediaAccountId, { invitesReceivedSynced: true }, this.logger);
                this.logger.info('Marked received invites as synced for media account', results);
            }

            // If no cursor, we've reached the end
            if(!newReceivedCursor){
                receivedLooping = false;
                let results = await updateRecord("MediaAccount", this.mediaAccountId, { invitesReceivedSynced: true }, this.logger);
                this.logger.info('Marked received invites as synced for media account', results);
            }
        }
        
        return { success: true, message: 'Invite sync completed' };

    }catch (error) {
        this.logger.error('Error during invite sync', { error: error.message, stack: error.stack });
        return { success: false, message: 'Error during invite sync', 
            errors: [error.message] };
    }
}

module.exports = { inviteSync };