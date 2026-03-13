/**
 * Engagement Campaign - Main Campaign Pipeline Job Handler
 * 
 * Orchestrates the full engagement campaign cycle:
 * 1. Perform SN people search (reuses existing search infrastructure)
 * 2. Filter results through LLM for target audience relevance
 * 3. Search for posts by relevant profiles
 * 4. Score posts through LLM for engagement potential
 * 5. Generate voice-matched comments via LLM
 * 6. Post comments + add reactions via Unipile
 * 7. Track all engagements in local SQLite for monitoring
 * 
 * Called by: engagementCampaignExecutor.js
 * Bound to: processor (ClientWorker) instance via .call(this, data)
 */

const { remainingCheck } = require('../../../utilities/jobHandlers/jobUtilities/remainingCheck');
const { searchPosts } = require('../fetch_requests/searchPosts');
const { sendComment } = require('../fetch_requests/sendComment');
const { addReaction } = require('../fetch_requests/addReaction');
const { filterProfiles } = require('../llm/profileFilter');
const { analyzePosts } = require('../llm/postAnalyzer');
const { generateEngagementComment } = require('../llm/commentGenerator');

/**
 * @param {Object} data
 * @param {Object} data.campaign - { id, audienceDescription, campaignGoal, searchFormId }
 * @param {Object} data.voiceContext - { styleSummary, backgroundSummary }
 * @param {string} data.mediaAccountId
 * @param {Object} data.cursors - { profileCursor, postCursor }
 */
async function engagementCampaign(data) {
    const { campaign, voiceContext, mediaAccountId } = data;
    const { styleSummary, backgroundSummary } = voiceContext;
    const results = { profilesFiltered: 0, postsAnalyzed: 0, commentsMade: 0, errors: [] };

    try {
        // Step 1: Get API limits for post search and comment
        const searchApiParams = await this.getApiMethod('CONTENT_COACH_POST_SEARCH');
        const commentApiParams = await this.getApiMethod('CONTENT_COACH_COMMENT');

        const searchCheck = remainingCheck(searchApiParams);
        const commentCheck = remainingCheck(commentApiParams);

        if (!searchCheck.canCall) {
            this.logger.warn('Post search API limit reached');
            return { success: false, message: 'Post search API limit reached', results };
        }
        if (!commentCheck.canCall) {
            this.logger.warn('Comment API limit reached');
            return { success: false, message: 'Comment API limit reached', results };
        }

        // Step 2: Get pre-filtered profiles from the campaign's saved search results
        // (The SN search itself is handled by the existing sn_people_search task type.
        //  This handler receives already-fetched profiles to process.)
        const profiles = data.profiles || [];

        if (profiles.length === 0) {
            this.logger.info('No profiles to process in engagement campaign');
            return { success: true, message: 'No profiles to process', results };
        }

        // Step 3: Filter profiles through LLM for relevance
        this.sendNotification('Filtering profiles for target audience relevance...');
        const filterResult = await filterProfiles(
            this.anthropic,
            profiles,
            campaign.audienceDescription,
            campaign.campaignGoal,
            this.logger
        );

        if (!filterResult.success) {
            results.errors.push(`Profile filtering failed: ${filterResult.error}`);
            this.logger.error('Profile filtering failed', { error: filterResult.error });
            return { success: false, message: 'Profile filtering failed', results };
        }

        const relevantProfiles = filterResult.profiles.filter(p => p.relevance === 'high');
        results.profilesFiltered = relevantProfiles.length;
        this.logger.info('Profiles filtered', {
            total: profiles.length,
            relevant: relevantProfiles.length
        });

        if (relevantProfiles.length === 0) {
            this.sendNotification('No high-relevance profiles found in this batch');
            return { success: true, message: 'No relevant profiles', results };
        }

        // Step 4: For each relevant profile, search for their posts
        for (const profile of relevantProfiles) {
            // Check pause/stop state between profiles (mimic human pacing)
            if (this.paused || this.stopped) {
                this.logger.info('Campaign paused/stopped between profiles');
                break;
            }

            try {
                // Human-like delay between profile processing (30-90 seconds)
                const profileDelay = 30000 + Math.random() * 60000;
                await this.sleep(profileDelay);

                this.sendNotification(`Searching posts by ${profile.name || 'profile'}...`);

                const postSearchResult = await searchPosts(
                    this.id,
                    this.logger,
                    { author_id: profile.id, cursor: data.cursors?.postCursor }
                );

                // Update API call count
                await this.sqlite.helpers.updateApiLimit(
                    searchApiParams.id,
                    searchApiParams.limit_day, searchApiParams.limit_week, searchApiParams.limit_month,
                    searchApiParams.limit_set_day, searchApiParams.limit_set_week, searchApiParams.limit_set_month,
                    searchApiParams.delay_min, searchApiParams.delay_max, searchApiParams.priority,
                    searchApiParams.week_constraint, searchApiParams.day_constraint, searchApiParams.active,
                    searchApiParams.calls_made_day + 1,
                    searchApiParams.calls_made_week + 1,
                    searchApiParams.calls_made_month + 1
                );

                if (postSearchResult.error || !postSearchResult.response?.items?.length) {
                    this.logger.info('No posts found for profile', { profileId: profile.id });
                    continue;
                }

                const posts = postSearchResult.response.items;
                results.postsAnalyzed += posts.length;

                // Step 5: Score posts through LLM
                const postAnalysis = await analyzePosts(
                    this.anthropic,
                    posts,
                    profile,
                    campaign.campaignGoal,
                    backgroundSummary,
                    this.logger
                );

                if (!postAnalysis.success || !postAnalysis.targets?.length) {
                    continue;
                }

                // Step 6: Generate and post comment on the top-priority post
                const topTarget = postAnalysis.targets[0];
                const targetPost = posts[topTarget.post_index] || posts.find(p => p.id === topTarget.post_id);

                if (!targetPost) {
                    this.logger.warn('Target post not found in results', { topTarget });
                    continue;
                }

                // Get previous comments for deduplication
                const previousComments = await this.sqlite.helpers.getRecentComments?.(mediaAccountId, 5) || [];

                const commentResult = await generateEngagementComment(
                    this.anthropic,
                    targetPost.text || targetPost.content || '',
                    profile.name || 'Author',
                    styleSummary,
                    backgroundSummary,
                    campaign.campaignGoal,
                    topTarget.engagement_angle,
                    previousComments.map(c => c.comment_text),
                    this.logger
                );

                if (!commentResult.success) {
                    results.errors.push(`Comment generation failed for ${profile.name}`);
                    continue;
                }

                // Human-like delay before commenting (10-30 seconds)
                const commentDelay = 10000 + Math.random() * 20000;
                await this.sleep(commentDelay);

                // Post the comment
                this.sendNotification(`Commenting on post by ${profile.name || 'profile'}...`);
                const postCommentResult = await sendComment(
                    this.id,
                    targetPost.id,
                    commentResult.comment,
                    this.logger
                );

                // Update comment API call count
                await this.sqlite.helpers.updateApiLimit(
                    commentApiParams.id,
                    commentApiParams.limit_day, commentApiParams.limit_week, commentApiParams.limit_month,
                    commentApiParams.limit_set_day, commentApiParams.limit_set_week, commentApiParams.limit_set_month,
                    commentApiParams.delay_min, commentApiParams.delay_max, commentApiParams.priority,
                    commentApiParams.week_constraint, commentApiParams.day_constraint, commentApiParams.active,
                    commentApiParams.calls_made_day + 1,
                    commentApiParams.calls_made_week + 1,
                    commentApiParams.calls_made_month + 1
                );

                if (postCommentResult.error) {
                    results.errors.push(`Comment post failed for ${profile.name}: ${postCommentResult.error.message}`);
                    continue;
                }

                // Also react to the post (human-like behavior)
                const reactionDelay = 2000 + Math.random() * 5000;
                await this.sleep(reactionDelay);
                await addReaction(this.id, targetPost.id, 'LIKE', this.logger);

                results.commentsMade++;

                // Track engagement in local SQLite
                if (this.sqlite.helpers.trackEngagement) {
                    await this.sqlite.helpers.trackEngagement({
                        mediaAccountId,
                        campaignId: campaign.id,
                        profileId: profile.id,
                        profileName: profile.name,
                        postId: targetPost.id,
                        commentText: commentResult.comment,
                        status: 'commented',
                        createdAt: new Date().toISOString()
                    });
                }

                this.logger.info('Engagement completed for profile', {
                    profileName: profile.name,
                    postId: targetPost.id,
                    commentLength: commentResult.comment.length
                });

            } catch (profileError) {
                this.logger.error('Error processing profile in campaign', {
                    profileId: profile.id,
                    error: profileError.message
                });
                results.errors.push(`Profile ${profile.id}: ${profileError.message}`);
            }
        }

        this.sendNotification(`Campaign batch complete: ${results.commentsMade} comments posted`);
        return { success: true, message: 'Campaign batch processed', results };

    } catch (error) {
        this.logger.error('Engagement campaign error', {
            error: error.message,
            stack: error.stack,
            campaignId: campaign?.id
        });
        return { success: false, message: error.message, results };
    }
}

module.exports = { engagementCampaign };
