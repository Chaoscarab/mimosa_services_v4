/**
 * Monitor Engagement - Reply Monitoring Job Handler
 * 
 * Polls LinkedIn for replies to our comments, then:
 * 1. Fetches comments on posts where we've engaged
 * 2. Identifies new replies to our comments
 * 3. Sends replies through sentiment analysis LLM
 * 4. Updates engagement status based on sentiment
 * 5. Queues follow-up actions (connection request, reply, or disengage)
 * 
 * Called by: monitorEngagementExecutor.js
 * Bound to: processor (ClientWorker) instance via .call(this, data)
 */

const { remainingCheck } = require('../../../utilities/jobHandlers/jobUtilities/remainingCheck');
const { getCommentReplies } = require('../fetch_requests/getCommentReplies');
const { analyzeSentiment } = require('../llm/sentimentAnalyzer');

/**
 * @param {Object} data
 * @param {string} data.mediaAccountId
 * @param {number} [data.maxPostsToCheck=10] - Max posts to check per run
 */
async function monitorEngagement(data) {
    const { mediaAccountId } = data;
    const maxPostsToCheck = data.maxPostsToCheck || 10;
    const results = { postsChecked: 0, newReplies: 0, actionsQueued: [] };

    try {
        // Check API limits for reading comments
        const apiParams = await this.getApiMethod('CONTENT_COACH_POST_SEARCH');
        const apiCheck = remainingCheck(apiParams);

        if (!apiCheck.canCall) {
            this.logger.warn('Post search API limit reached - cannot check replies');
            return { success: false, message: 'API limit reached', results };
        }

        // Get all active engagements we need to monitor
        const activeEngagements = await this.sqlite.helpers.getActiveEngagements?.(mediaAccountId) || [];

        if (activeEngagements.length === 0) {
            this.logger.info('No active engagements to monitor');
            return { success: true, message: 'No engagements to monitor', results };
        }

        this.sendNotification(`Monitoring ${activeEngagements.length} active engagements...`);

        // Process up to maxPostsToCheck engagements
        const toCheck = activeEngagements.slice(0, maxPostsToCheck);

        for (const engagement of toCheck) {
            if (this.paused || this.stopped) {
                this.logger.info('Monitoring paused/stopped');
                break;
            }

            try {
                // Human-like delay between checks (15-45 seconds)
                const checkDelay = 15000 + Math.random() * 30000;
                await this.sleep(checkDelay);

                // Fetch comments on the post
                const commentsResult = await getCommentReplies(
                    this.id,
                    engagement.postId,
                    this.logger
                );

                results.postsChecked++;

                // Update API call count
                await this.sqlite.helpers.updateApiLimit(
                    apiParams.id,
                    apiParams.limit_day, apiParams.limit_week, apiParams.limit_month,
                    apiParams.limit_set_day, apiParams.limit_set_week, apiParams.limit_set_month,
                    apiParams.delay_min, apiParams.delay_max, apiParams.priority,
                    apiParams.week_constraint, apiParams.day_constraint, apiParams.active,
                    apiParams.calls_made_day + results.postsChecked,
                    apiParams.calls_made_week + results.postsChecked,
                    apiParams.calls_made_month + results.postsChecked
                );

                if (commentsResult.error || !commentsResult.response?.items?.length) {
                    continue;
                }

                // Find replies to our comment
                // Our comment should be tracked in the engagement record
                const ourCommentText = engagement.commentText;
                const allComments = commentsResult.response.items;

                // Look for comments that appeared after ours and reference our comment
                // or are direct thread replies (Unipile may structure as parent/child)
                const newReplies = allComments.filter(comment => {
                    // Skip our own comments
                    if (comment.text === ourCommentText) return false;
                    // Check if this is a new reply we haven't processed
                    if (engagement.lastCheckedCommentIds?.includes(comment.id)) return false;
                    return true;
                });

                if (newReplies.length === 0) continue;

                results.newReplies += newReplies.length;

                // Analyze sentiment of each reply
                for (const reply of newReplies) {
                    const sentimentResult = await analyzeSentiment(
                        this.anthropic,
                        engagement.postContent || '',
                        ourCommentText,
                        reply.text,
                        reply.author?.name || 'Unknown',
                        this.logger
                    );

                    if (!sentimentResult.success) {
                        this.logger.warn('Sentiment analysis failed for reply', {
                            replyId: reply.id,
                            error: sentimentResult.error
                        });
                        continue;
                    }

                    const { sentiment, action } = sentimentResult;

                    this.logger.info('Reply sentiment analyzed', {
                        postId: engagement.postId,
                        replyAuthor: reply.author?.name,
                        sentiment,
                        recommendedAction: action
                    });

                    // Update engagement status
                    if (this.sqlite.helpers.updateEngagementStatus) {
                        await this.sqlite.helpers.updateEngagementStatus(
                            engagement.id,
                            {
                                status: `reply_${sentiment}`,
                                lastReplyText: reply.text,
                                lastReplyAuthor: reply.author?.name,
                                recommendedAction: action,
                                lastCheckedAt: new Date().toISOString()
                            }
                        );
                    }

                    // Queue follow-up action based on sentiment
                    if (action === 'send_connection_request') {
                        results.actionsQueued.push({
                            type: 'CONTENT_COACH_FOLLOW_UP',
                            profileId: reply.author?.provider_id || engagement.profileId,
                            profileName: reply.author?.name || engagement.profileName,
                            postId: engagement.postId,
                            action: 'connection_request'
                        });
                    } else if (action === 'reply_to_deepen') {
                        results.actionsQueued.push({
                            type: 'CONTENT_COACH_COMMENT',
                            postId: engagement.postId,
                            replyToText: reply.text,
                            action: 'follow_up_reply'
                        });
                    }
                    // 'wait_and_monitor' and 'disengage' require no immediate action
                }

            } catch (engagementError) {
                this.logger.error('Error monitoring engagement', {
                    engagementId: engagement.id,
                    postId: engagement.postId,
                    error: engagementError.message
                });
            }
        }

        this.sendNotification(
            `Monitoring complete: ${results.postsChecked} posts checked, ${results.newReplies} new replies, ${results.actionsQueued.length} follow-up actions`
        );

        return { success: true, message: 'Monitoring complete', results };

    } catch (error) {
        this.logger.error('Monitor engagement error', {
            error: error.message,
            stack: error.stack
        });
        return { success: false, message: error.message, results };
    }
}

module.exports = { monitorEngagement };
