const { remainingCheck } = require('./jobUtilities/remainingCheck');
const { readRecord, createRecord, updateRecord, deleteRecord } = require('../../../utilities/database/postgres/queries/CorePgCRUD');
const { getSentInvites } = require('../fetch_requests/getSentInvites');
const { cancelInvitation } = require('../fetch_requests/cancelInvitation');

const ONE_WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const CURSOR_TYPE = 'invite_cleanup_sent';

async function cleanOldInvites() {

    let cleanupApi = null;

    try {
        cleanupApi = await this.getApiMethod('INVITE_CLEANUP');
        let cleanupApiCheck = remainingCheck(cleanupApi);

        if (!cleanupApiCheck.canCall) {
            this.logger.info('INVITE_CLEANUP API limits reached - skipping invite cleanup');
            return { success: true, message: 'API limits reached, skipping cleanup', errors: null };
        }

        // task.calls is set by the algorithm scheduler per tranche
        const maxCancelsThisRun = this.currentTask.calls || 10;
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
        let reachedEndWithNoOldInvites = false;

        while (running && cancelledCount < maxCancelsThisRun) {
            // Check API limits before each page fetch
            cleanupApi = await this.getApiMethod('INVITE_CLEANUP');
            if (cleanupApi.calls_made_day >= cleanupApi.limit_day || cleanupApi.calls_made_week >= cleanupApi.limit_week) {
                this.logger.info('INVITE_CLEANUP API limits reached during invite cleanup');
                break;
            }

            // Fetch a page of sent invitations (limit=100 per page)
            // If no cursor, calls without one to get the newest invites first
            let sentResult = await getSentInvites(this.id, cursor, this.logger);

            if (!sentResult || sentResult.error) {
                this.logger.error('Error fetching sent invitations for cleanup', { error: sentResult?.error });
                break;
            }

            if (!sentResult.response || !sentResult.response.items || sentResult.response.items.length === 0) {
                this.logger.info('No more sent invitations to process');
                // Pagination exhausted - delete cursor and mark cleanup complete
                if (cursorRowId) {
                    await deleteRecord('Cursor', cursorRowId, this.logger);
                    this.logger.info('Cleared invite cleanup cursor (pagination exhausted)');
                }
                reachedEndWithNoOldInvites = true;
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

            // If no old invites on this page and no more pages, cleanup is complete
            if (oldInvites.length === 0 && !sentResult.response.cursor) {
                this.logger.info('No old invitations found and no more pages - cleanup complete');
                if (cursorRowId) {
                    await deleteRecord('Cursor', cursorRowId, this.logger);
                    this.logger.info('Cleared invite cleanup cursor (no old invites remaining)');
                }
                reachedEndWithNoOldInvites = true;
                running = false;
                break;
            }

            // If no old invites on this page but more pages exist, advance cursor
            if (oldInvites.length === 0 && sentResult.response.cursor) {
                cursor = sentResult.response.cursor;
                this.logger.info('No old invites on this page, advancing to next page', { cursor });
                continue;
            }

            // Process old invites
            for (const invite of oldInvites) {
                if (cancelledCount >= maxCancelsThisRun) {
                    this.logger.info('Reached cancel limit for this tranche', { cancelledCount, maxCancelsThisRun });
                    running = false;
                    break;
                }

                // Re-check API limits before each cancel
                cleanupApi = await this.getApiMethod('INVITE_CLEANUP');
                if (cleanupApi.calls_made_day >= cleanupApi.limit_day || cleanupApi.calls_made_week >= cleanupApi.limit_week) {
                    this.logger.info('INVITE_CLEANUP API limits reached during cancellation loop');
                    running = false;
                    break;
                }

                // Human-like delay between cancellations
                let timeoutPromise = this.timeoutHandler.createProcessorPromise(cleanupApi.delay_min, cleanupApi.delay_max);
                let timeoutRes = await timeoutPromise;

                if (timeoutRes === 'interrupted') {
                    this.logger.info('Invite cleanup interrupted by incoming task');
                    return { success: true, message: 'Invite cleanup interrupted by incoming task', interrupted: true };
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

                    if (cancelResult.error.isRetryable === false) {
                        this.logger.error('Non-retryable error canceling invitation - stopping cleanup', {
                            error: cancelResult.error
                        });
                        running = false;
                        break;
                    }
                    continue;
                }

                this.logger.info('Successfully canceled old invitation', {
                    invitationId: invite.id,
                    invitedUser: invite.invited_user,
                    inviteDate: invite.parsed_datetime
                });

                cancelledCount++;

                // Update API call count
                let calls_made_day = cleanupApi.calls_made_day + 1;
                let calls_made_week = cleanupApi.calls_made_week + 1;
                let calls_made_month = cleanupApi.calls_made_month + 1;
                await this.sqlite.helpers.updateApiLimit(
                    cleanupApi.id,
                    cleanupApi.limit_day,
                    cleanupApi.limit_week,
                    cleanupApi.limit_month,
                    cleanupApi.limit_set_day,
                    cleanupApi.limit_set_week,
                    cleanupApi.limit_set_month,
                    cleanupApi.delay_min,
                    cleanupApi.delay_max,
                    cleanupApi.priority,
                    cleanupApi.week_constraint,
                    cleanupApi.day_constraint,
                    cleanupApi.active,
                    calls_made_day,
                    calls_made_week,
                    calls_made_month
                );

                if (calls_made_day >= cleanupApi.limit_day || calls_made_week >= cleanupApi.limit_week ||
                    (cleanupApi.limit_month && calls_made_month >= cleanupApi.limit_month)) {
                    this.logger.info('INVITE_CLEANUP API limits reached after cancel update');
                    running = false;
                    break;
                }
            }

            // If limit reached, save cursor for next tranche/day
            if (!running && cancelledCount >= maxCancelsThisRun && sentResult.response.cursor) {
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
            } else if (running && sentResult.response.cursor) {
                // Still running, advance to next page
                cursor = sentResult.response.cursor;
            } else if (!sentResult.response.cursor) {
                // No more pages
                if (cursorRowId) {
                    await deleteRecord('Cursor', cursorRowId, this.logger);
                    this.logger.info('Cleared invite cleanup cursor (no more pages)');
                }
                reachedEndWithNoOldInvites = true;
                running = false;
            }
        }

        // If we reached the end of invites with no old ones remaining, mark cleanedCompleted
        if (reachedEndWithNoOldInvites) {
            try {
                await updateRecord('MediaAccount', this.mediaAccountId, {
                    cleanedCompleted: new Date().toISOString()
                }, this.logger);
                this.logger.info('Updated cleanedCompleted on MediaAccount - invite list fully cleaned');
            } catch (updateErr) {
                this.logger.warn('Failed to update cleanedCompleted (column may not exist yet)', {
                    error: updateErr.message
                });
            }
        }

        this.logger.info('Invite cleanup completed', {
            cancelledCount,
            maxCancelsThisRun,
            reachedEndWithNoOldInvites
        });

        return { success: true, message: `Cancelled ${cancelledCount} old invitations`, errors: null };

    } catch (error) {
        this.logger.error('Invite cleanup error:', {
            message: error.message,
            stack: error.stack,
            cleanupApi: cleanupApi ? {
                id: cleanupApi.id,
                calls_made_day: cleanupApi.calls_made_day,
                calls_made_week: cleanupApi.calls_made_week,
                limit_day: cleanupApi.limit_day,
                limit_week: cleanupApi.limit_week
            } : 'not_loaded'
        });
        throw error;
    }
}

module.exports = { cleanOldInvites };
