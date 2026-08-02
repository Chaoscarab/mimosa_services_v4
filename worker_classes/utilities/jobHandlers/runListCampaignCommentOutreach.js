const { createId } = require('@paralleldrive/cuid2');
const { rawQuery, readRecord } = require('../../../utilities/database/postgres/queries/CorePgCRUD');
const { remainingCheck } = require('./jobUtilities/remainingCheck');
const { getProfileByIdentifier } = require('../fetch_requests/getProfileByIdentifier');
const { searchPosts } = require('../../../beta_features/content_coach/fetch_requests/searchPosts');
const { sendComment } = require('../../../beta_features/content_coach/fetch_requests/sendComment');
const { analyzePosts } = require('../../../beta_features/content_coach/llm/postAnalyzer');
const { generateEngagementComment } = require('../../../beta_features/content_coach/llm/commentGenerator');

const MAX_POSTS_TO_RANK = 10;

function postTimestamp(post) {
    const raw = post.created_at || post.date || post.posted_at || post.parsed_datetime;
    const parsed = typeof raw === 'number' ? raw : Date.parse(raw);
    return Number.isNaN(parsed) ? 0 : parsed;
}

function extractIdentifierFromLinkedInUrl(linkedinUrl) {
    if (!linkedinUrl || typeof linkedinUrl !== 'string') {
        return null;
    }

    const trimmed = linkedinUrl.trim();
    if (!trimmed) {
        return null;
    }

    const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed.replace(/^\/+/, '')}`;

    try {
        const parsed = new URL(candidate);
        const host = parsed.hostname.replace(/^www\./i, '').toLowerCase();
        if (!host.endsWith('linkedin.com')) {
            return null;
        }

        const parts = parsed.pathname.split('/').filter(Boolean);
        if (parts.length === 0) {
            return null;
        }

        // Only person profile URLs are valid for getProfileByIdentifier in this flow.
        if (parts[0].toLowerCase() === 'in' && parts[1]) {
            return decodeURIComponent(parts[1]);
        }

        return null;
    } catch (_error) {
        return null;
    }
}

async function updateApiUsage(worker, api) {
    const callsMadeDay = (api.calls_made_day || 0) + 1;
    const callsMadeWeek = (api.calls_made_week || 0) + 1;
    const callsMadeMonth = (api.calls_made_month || 0) + 1;

    await worker.sqlite.helpers.updateApiLimit(
        api.id,
        api.limit_day,
        api.limit_week,
        api.limit_month,
        api.limit_set_day,
        api.limit_set_week,
        api.limit_set_month,
        api.delay_min,
        api.delay_max,
        api.priority,
        api.week_constraint,
        api.day_constraint,
        api.active,
        callsMadeDay,
        callsMadeWeek,
        callsMadeMonth
    );

    api.calls_made_day = callsMadeDay;
    api.calls_made_week = callsMadeWeek;
    api.calls_made_month = callsMadeMonth;
}

async function awaitApiDelay(worker, api, label) {
    const timeoutPromise = worker.timeoutHandler.createProcessorPromise(api.delay_min, api.delay_max);
    const timeoutRes = await timeoutPromise;

    if (timeoutRes === 'interrupted') {
        worker.logger.info(`${label} interrupted by incoming task`);
        return false;
    }

    return true;
}

async function getCampaign(processor, listCampaignId) {
    const result = await rawQuery({
        text: `SELECT lc.id, lc.name, lc."workerId", lc."scheduledDate", lc.active
               FROM list_campaign lc
               WHERE lc.id = $1 AND lc."workerId" = $2`,
        values: [listCampaignId, processor.mediaAccountId]
    }, processor.logger);

    return result?.data?.[0] || null;
}

async function getPendingListAccounts(processor, listCampaignId, limit) {
    const result = await rawQuery({
        text: `SELECT la.id AS "listAccountId", la."linkedinUrl"
               FROM list_account la
               JOIN list_campaign lc ON lc.id = la."listCampaignId"
               WHERE la."listCampaignId" = $1
               AND lc."workerId" = $2
               ORDER BY la."createdAt" ASC
               LIMIT $3`,
        values: [listCampaignId, processor.mediaAccountId, limit]
    }, processor.logger);

    return result?.data || [];
}

async function saveOutreachAndDeleteListAccount(processor, listCampaignId, profileId, listAccountId) {
    const outreachId = createId();

    await rawQuery({
        text: `WITH upserted AS (
                   INSERT INTO list_campaign_outreach (id, "listCampaignId", "profileId", sent, "createdAt", "updatedAt")
                   VALUES ($1, $2, $3, TRUE, NOW(), NOW())
                   ON CONFLICT ("listCampaignId", "profileId")
                   DO UPDATE SET sent = TRUE, "updatedAt" = NOW()
               ), deleted AS (
                   DELETE FROM list_account
                   WHERE id = $4
               )
               SELECT $1 AS id`,
        values: [outreachId, listCampaignId, profileId, listAccountId]
    }, processor.logger);

    return outreachId;
}

async function runListCampaignCommentOutreach(data) {
    const listCampaignId = data?.listCampaignId;
    const callLimit = Math.max(1, Number(data?.callNumber ?? this.currentTask?.calls ?? 1));

    if (!listCampaignId) {
        throw new Error('listCampaignId is required');
    }

    if (!this.anthropic) {
        throw new Error('Anthropic client is not initialized on worker');
    }

    const campaign = await getCampaign(this, listCampaignId);
    if (!campaign) {
        throw new Error(`List campaign ${listCampaignId} not found for media account ${this.mediaAccountId}`);
    }

    const voiceContextResult = await readRecord('voice_context', { mediaAccountId: this.mediaAccountId }, this.logger);
    const voiceContext = Array.isArray(voiceContextResult?.data) ? voiceContextResult.data[0] : voiceContextResult?.data;
    const backgroundSummary = voiceContext?.backgroundSummary || voiceContext?.styleSummary || '';
    const campaignGoal = campaign.name || 'Start a relevant conversation with this lead.';

    let profileApi = await this.getApiMethod('LINKEDIN_GET_PROFILE_BY_IDENTIFIER');
    let postApi = await this.getApiMethod('CONTENT_COACH_POST_SEARCH');
    let commentApi = await this.getApiMethod('CONTENT_COACH_COMMENT');

    const results = {
        listCampaignId,
        attempted: 0,
        commented: 0,
        skipped: 0,
        errors: [],
    };

    const pendingListAccounts = await getPendingListAccounts(this, listCampaignId, Math.max(callLimit * 5, callLimit));

    for (const nextListAccount of pendingListAccounts) {
        if (results.commented >= callLimit) {
            break;
        }

        results.attempted += 1;

        const identifier = extractIdentifierFromLinkedInUrl(nextListAccount.linkedinUrl);
        if (!identifier) {
            results.skipped += 1;
            results.errors.push(`Could not parse LinkedIn identifier from ${nextListAccount.linkedinUrl}`);
            continue;
        }

        profileApi = await this.getApiMethod('LINKEDIN_GET_PROFILE_BY_IDENTIFIER');
        if (!remainingCheck(profileApi).canCall) {
            if (typeof this.apiLimitReachedCleanup === 'function') {
                this.apiLimitReachedCleanup('LINKEDIN_GET_PROFILE_BY_IDENTIFIER');
            }
            break;
        }

        const profileDelayOk = await awaitApiDelay(this, profileApi, 'List campaign profile fetch');
        if (!profileDelayOk) {
            return { success: true, interrupted: true, results };
        }

        const profileResult = await getProfileByIdentifier(this.id, identifier, this.logger);
        if (profileResult.error || !profileResult.response) {
            results.skipped += 1;
            results.errors.push(`Profile lookup failed for ${nextListAccount.linkedinUrl}`);
            continue;
        }
        await updateApiUsage(this, profileApi);

        const profile = profileResult.response;
        const profileId = profile.id || profile.public_identifier || identifier;

        postApi = await this.getApiMethod('CONTENT_COACH_POST_SEARCH');
        if (!remainingCheck(postApi).canCall) {
            if (typeof this.apiLimitReachedCleanup === 'function') {
                this.apiLimitReachedCleanup('CONTENT_COACH_POST_SEARCH');
            }
            break;
        }

        const searchDelayOk = await awaitApiDelay(this, postApi, 'List campaign post search');
        if (!searchDelayOk) {
            return { success: true, interrupted: true, results };
        }

        const postsResult = await searchPosts(this.id, this.logger, { author_id: profileId });
        if (postsResult.error || !postsResult.response?.items?.length) {
            await updateApiUsage(this, postApi);
            results.skipped += 1;
            continue;
        }
        await updateApiUsage(this, postApi);

        const posts = postsResult.response.items
            .filter((post) => {
                const text = post.text || post.content || '';
                return Boolean(text && String(text).trim());
            })
            .sort((a, b) => postTimestamp(b) - postTimestamp(a))
            .slice(0, MAX_POSTS_TO_RANK);

        if (posts.length === 0) {
            results.skipped += 1;
            continue;
        }

        const postAnalysis = await analyzePosts(
            this.anthropic,
            posts,
            {
                name: profile.name || profile.full_name || identifier,
                headline: profile.headline || profile.occupation || '',
                company: profile.company || profile.current_company || '',
            },
            campaignGoal,
            backgroundSummary,
            this.logger
        );

        if (!postAnalysis.success || !postAnalysis.selectedPosts?.length) {
            results.skipped += 1;
            continue;
        }

        const selectedPost = postAnalysis.selectedPosts[0];
        const targetPost = posts[selectedPost.post_index] || posts.find((post) => post.id === selectedPost.post_id);
        if (!targetPost) {
            results.skipped += 1;
            continue;
        }

        const previousComments = this.sqlite.helpers.getRecentComments
            ? await this.sqlite.helpers.getRecentComments(this.mediaAccountId, 5)
            : [];

        const commentResult = await generateEngagementComment(
            this.anthropic,
            targetPost.text || targetPost.content || '',
            {
                name: profile.name || profile.full_name || identifier,
                headline: profile.headline || profile.occupation || '',
            },
            backgroundSummary,
            campaignGoal,
            selectedPost.engagement_angle || 'Add a relevant perspective that starts a conversation.',
            previousComments.map((comment) => comment.comment_text),
            this.logger
        );

        if (!commentResult.success || !commentResult.comment) {
            results.skipped += 1;
            results.errors.push(`Comment generation failed for ${profileId}`);
            continue;
        }

        commentApi = await this.getApiMethod('CONTENT_COACH_COMMENT');
        if (!remainingCheck(commentApi).canCall) {
            if (typeof this.apiLimitReachedCleanup === 'function') {
                this.apiLimitReachedCleanup('CONTENT_COACH_COMMENT');
            }
            break;
        }

        const commentDelayOk = await awaitApiDelay(this, commentApi, 'List campaign comment post');
        if (!commentDelayOk) {
            return { success: true, interrupted: true, results };
        }

        const sendCommentResult = await sendComment(this.id, targetPost.id, commentResult.comment, this.logger);
        if (sendCommentResult.error) {
            results.skipped += 1;
            results.errors.push(`Comment post failed for ${profileId}`);
            continue;
        }
        await updateApiUsage(this, commentApi);

        if (this.sqlite.helpers.saveComment) {
            await this.sqlite.helpers.saveComment(this.mediaAccountId, commentResult.comment, targetPost.id);
        }

        await saveOutreachAndDeleteListAccount(this, listCampaignId, profileId, nextListAccount.listAccountId);

        results.commented += 1;
    }

    return {
        success: true,
        results,
        message: `Processed ${results.commented} list campaign comment(s)`,
    };
}

module.exports = { runListCampaignCommentOutreach };