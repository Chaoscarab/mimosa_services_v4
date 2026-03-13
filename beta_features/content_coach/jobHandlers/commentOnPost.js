/**
 * Comment On Post - Individual Comment Posting Job Handler
 * 
 * Handles a single comment operation on a specific post.
 * Generates voice-matched comment via LLM, posts it, and tracks it.
 * 
 * Used for:
 * - Retrying a failed comment from the main campaign
 * - Manual comment requests from the UI
 * - Queued individual comment tasks
 * 
 * Called by: commentOnPostExecutor.js
 * Bound to: processor (ClientWorker) instance via .call(this, data)
 */

const { remainingCheck } = require('../../../utilities/jobHandlers/jobUtilities/remainingCheck');
const { sendComment } = require('../fetch_requests/sendComment');
const { addReaction } = require('../fetch_requests/addReaction');
const { generateEngagementComment } = require('../llm/commentGenerator');

/**
 * @param {Object} data
 * @param {Object} data.post - { id, text, authorName }
 * @param {Object} data.voiceContext - { styleSummary, backgroundSummary }
 * @param {string} data.campaignGoal
 * @param {string} data.engagementAngle - Suggested approach for the comment
 * @param {string} data.mediaAccountId
 * @param {boolean} [data.addReaction=true] - Whether to also react to the post
 */
async function commentOnPost(data) {
    const { post, voiceContext, campaignGoal, engagementAngle, mediaAccountId } = data;
    const { styleSummary, backgroundSummary } = voiceContext;
    const shouldReact = data.addReaction !== false;

    try {
        // Check API limits
        const apiParams = await this.getApiMethod('CONTENT_COACH_COMMENT');
        const apiCheck = remainingCheck(apiParams);

        if (!apiCheck.canCall) {
            this.logger.warn('Comment API limit reached');
            return { success: false, message: 'Comment API limit reached' };
        }

        // Get previous comments for deduplication
        const previousComments = await this.sqlite.helpers.getRecentComments?.(mediaAccountId, 5) || [];

        // Generate comment via LLM
        this.sendNotification(`Generating comment for post by ${post.authorName || 'author'}...`);
        const commentResult = await generateEngagementComment(
            this.anthropic,
            post.text,
            post.authorName || 'Author',
            styleSummary,
            backgroundSummary,
            campaignGoal,
            engagementAngle || 'thoughtful engagement',
            previousComments.map(c => c.comment_text),
            this.logger
        );

        if (!commentResult.success) {
            this.logger.error('Comment generation failed', { error: commentResult.error });
            return { success: false, message: `Comment generation failed: ${commentResult.error}` };
        }

        // Human-like delay before posting (5-15 seconds)
        const prePostDelay = 5000 + Math.random() * 10000;
        await this.sleep(prePostDelay);

        // Post the comment
        this.sendNotification(`Posting comment on ${post.authorName || 'author'}'s post...`);
        const postResult = await sendComment(this.id, post.id, commentResult.comment, this.logger);

        // Update API call count
        await this.sqlite.helpers.updateApiLimit(
            apiParams.id,
            apiParams.limit_day, apiParams.limit_week, apiParams.limit_month,
            apiParams.limit_set_day, apiParams.limit_set_week, apiParams.limit_set_month,
            apiParams.delay_min, apiParams.delay_max, apiParams.priority,
            apiParams.week_constraint, apiParams.day_constraint, apiParams.active,
            apiParams.calls_made_day + 1,
            apiParams.calls_made_week + 1,
            apiParams.calls_made_month + 1
        );

        if (postResult.error) {
            this.logger.error('Comment posting failed', { error: postResult.error });
            return { success: false, message: `Comment posting failed: ${postResult.error.message}` };
        }

        // Optionally add reaction
        if (shouldReact) {
            const reactionDelay = 2000 + Math.random() * 5000;
            await this.sleep(reactionDelay);
            await addReaction(this.id, post.id, 'LIKE', this.logger);
        }

        // Track in local SQLite
        if (this.sqlite.helpers.trackEngagement) {
            await this.sqlite.helpers.trackEngagement({
                mediaAccountId,
                postId: post.id,
                profileName: post.authorName,
                commentText: commentResult.comment,
                status: 'commented',
                createdAt: new Date().toISOString()
            });
        }

        this.logger.info('Comment posted successfully', {
            postId: post.id,
            authorName: post.authorName,
            commentLength: commentResult.comment.length
        });

        return {
            success: true,
            message: 'Comment posted',
            comment: commentResult.comment,
            postId: post.id
        };

    } catch (error) {
        this.logger.error('Comment on post error', {
            error: error.message,
            postId: post?.id
        });
        return { success: false, message: error.message };
    }
}

module.exports = { commentOnPost };
