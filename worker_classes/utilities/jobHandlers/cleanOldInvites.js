const { remainingCheck } = require('./jobUtilities/remainingCheck');
const { readRecord, createRecord, updateRecord, deleteRecord } = require('../../../utilities/database/postgres/queries/CorePgCRUD');
const { getSentInvites } = require('../fetch_requests/getSentInvites');
const { cancelInvitation } = require('../fetch_requests/cancelInvitation');

const ONE_WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const CURSOR_TYPE = 'invite_cleanup_sent';

async function cleanOldInvites() {

    let sendApi = null;

    try {
        // Use the same API method as invite sending for rate limiting cancel calls
        sendApi = await this.getApiMethod('LINKEDIN_SALES_NAVIGATOR_MESSAGE');
        let sendApiCheck = remainingCheck(sendApi);

        if (!sendApiCheck.canCall) {
            this.logger.info('API limits reached - skipping invite cleanup');
            return { success: true, message: 'API limits reached, skipping cleanup', errors: null };
        }

        // Determine how many cancellations to perform this run (random spread)
        const maxCancelsThisRun = Math.floor(Math.random() * (this.currentTask.calls || 5)) + 1;
        this.logger.info('Invite cleanup starting', {
            maxCancelsThisRun,
            taskCalls: this.currentTask.calls
        });

        // Retrieve stored cursor for pagination continuity
        let cursorRows = await readRecord(
            'Cursor',
            { mediaAccountId: this.mediaAccountId, type: CURSOR_TYPE },
            this.logger
        );

        let cursor = null;
        let cursorRowId = null;
        if (cursorRows && cursorRows.data && Array.isArray(cursorRows.data) && cursorRows.data.length > 0) {
            cursor = cursorRows.data[0].cursor;
            cursorRowId = cursorRows.data[0].id;
            this.logger.info('Resuming invite cleanup from stored cursor', { cursor });
        }

        let cancelledCount = 0;
        let running = true;

        while (running && cancelledCount < maxCancelsThisRun) {
            // Check API limits before each page fetch
            sendApi = await this.getApiMethod('LINKEDIN_SALES_NAVIGATOR_MESSAGE');
            if (sendApi.calls_made_day >= sendApi.limit_day || sendApi.calls_made_week >= sendApi.limit_week) {
                this.logger.info('API limits reached during invite cleanup');
                break;
            }

            // Fetch a page of sent invitations
            let sentResult = await getSentInvites(this.id, cursor, this.logger);

            if (!sentResult || sentResult.error) {
                this.logger.error('Error fetching sent invitations for cleanup', { error: sentResult?.error });
                break;
            }

            if (!sentResult.response || !sentResult.response.items || sentResult.response.items.length === 0) {
                this.logger.info('No more sent invitations to process');
                // Pagination exhausted - delete cursor so next run starts fresh
                if (cursorRowId) {
                    await deleteRecord('Cursor', cursorRowId, this.logger);
                    this.logger.info('Cleared invite cleanup cursor (pagination exhausted)');
                }
                running = false;
                break;
            }

            const items = sentResult.response.items;
            this.logger.info('Fetched sent invitations page for cleanup', {
                itemCount: items.length,
                hasCursor: !!sentResult.response.cursor
            });

            // Filter to invitations older than one week
            const now = Date.now();
            const oldInvites = items.filter(item => {
                if (!item.parsed_datetime) return false;
                const inviteDate = new Date(item.parsed_datetime).getTime();
                return (now - inviteDate) >= ONE_WEEK_MS;
            });

            this.logger.info('Old invitations found on this page', {
                total: items.length,
                olderThanOneWeek: oldInvites.length
            });

            // Process old invites
            for (const invite of oldInvites) {
                if (cancelledCount >= maxCancelsThisRun) {
                    this.logger.info('Reached random cancel limit for this run', { cancelledCount, maxCancelsThisRun });
                    running = false;
                    break;
                }

                // Re-check API limits before each cancel
                sendApi = await this.getApiMethod('LINKEDIN_SALES_NAVIGATOR_MESSAGE');
                if (sendApi.calls_made_day >= sendApi.limit_day || sendApi.calls_made_week >= sendApi.limit_week) {
                    this.logger.info('API limits reached during cancellation loop');
                    running = false;
                    break;
                }

                // Human-like delay between cancellations
                let timeoutPromise = this.timeoutHandler.createProcessorPromise(sendApi.delay_min, sendApi.delay_max);
                let timeoutRes = await timeoutPromise;

                if (timeoutRes === 'interrupted') {
                    this.logger.warn('Invite cleanup interrupted during timeout');
                    return { success: false, message: 'Interrupted', errors: ['interrupted'] };
                }

                this.sendNotification(`Canceling old invite to ${invite.invited_user || 'unknown'}`);
                let cancelResult = await cancelInvitation({
                    invitation_id: invite.id,
                    account_id: this.id,
                    logger: this.logger
                });

                if (cancelResult.error) {
                    this.logger.warn('Failed to cancel invitation', {
                        invitationId: invite.id,
                        invitedUser: invite.invited_user,
                        error: cancelResult.error
                    });

                    // Non-retryable errors mean we should stop
                    if (cancelResult.error.isRetryable === false) {
                        this.logger.error('Non-retryable error canceling invitation - stopping cleanup', {
                            error: cancelResult.error
                        });
                        running = false;
                        break;
                    }
                    // Skip this invite on other errors but continue
                    continue;
                }

                this.logger.info('Successfully canceled old invitation', {
                    invitationId: invite.id,
                    invitedUser: invite.invited_user,
                    inviteDate: invite.parsed_datetime
                });

                cancelledCount++;

                // Update API call count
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

                if (send_calls_made_day >= sendApi.limit_day || send_calls_made_week >= sendApi.limit_week ||
                    (sendApi.limit_month && send_calls_made_month >= sendApi.limit_month)) {
                    this.logger.info('API limits reached after cancel update');
                    running = false;
                    break;
                }
            }

            // Store or update cursor for next run
            if (sentResult.response.cursor && running) {
                cursor = sentResult.response.cursor;
                if (cursorRowId) {
                    await updateRecord('Cursor', cursorRowId, { cursor: cursor }, this.logger);
                } else {
                    let created = await createRecord('Cursor', {
                        mediaAccountId: this.mediaAccountId,
                        type: CURSOR_TYPE,
                        cursor: cursor
                    }, this.logger);
                    if (created && created.data && created.data.id) {
                        cursorRowId = created.data.id;
                    }
                }
                this.logger.info('Stored invite cleanup cursor for next run', { cursor });
            } else if (!sentResult.response.cursor) {
                // No more pages - clear cursor for fresh start next time
                if (cursorRowId) {
                    await deleteRecord('Cursor', cursorRowId, this.logger);
                    this.logger.info('Cleared invite cleanup cursor (no more pages)');
                }
                running = false;
            }
        }

        this.logger.info('Invite cleanup completed', {
            cancelledCount,
            maxCancelsThisRun
        });

        return { success: true, message: `Cancelled ${cancelledCount} old invitations`, errors: null };

    } catch (error) {
        this.logger.error('Invite cleanup error:', {
            message: error.message,
            stack: error.stack,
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

module.exports = { cleanOldInvites };
