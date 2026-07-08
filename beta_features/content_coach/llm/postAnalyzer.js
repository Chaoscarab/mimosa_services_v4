/**
 * Post Analyzer - Engagement Target Selector
 * 
 * Takes a list of posts from a target profile and selects the best
 * ones for engagement (commenting) based on recency, relevance to
 * campaign goal, and engagement potential.
 * 
 * Input:  Array of posts, profile info, campaign goal
 * Output: Ranked list of posts to engage with
 */

/**
 * @param {Object} client - Anthropic SDK client
 * @param {Array} posts - Array of LinkedIn posts by the target profile
 * @param {Object} profileInfo - { name, headline, company }
 * @param {string} campaignGoal - Campaign objective
 * @param {string} backgroundSummary - Our user's professional background
 * @param {Object} logger
 * @returns {Promise<{success: boolean, selectedPosts?: Array, error?: string}>}
 */
const ANTHROPIC_MODEL = process.env.ANTHROPIC_MODEL || 'claude-3-5-sonnet-latest';

async function analyzePosts(client, posts, profileInfo, campaignGoal, backgroundSummary, logger) {
    // Trim posts to essential fields
    const postSummaries = posts.map((p, i) => ({
        index: i,
        id: p.id || p.post_id,
        text: p.text ? p.text.substring(0, 1000) : '',
        created_at: p.created_at || p.date,
        likes_count: p.likes_count || 0,
        comments_count: p.comments_count || 0,
        shares_count: p.shares_count || 0
    }));

    const prompt = `You are a LinkedIn engagement strategist. Select the best posts to comment on from this target profile's recent activity.

## OUR USER'S BACKGROUND:
${backgroundSummary}

## CAMPAIGN GOAL:
${campaignGoal}

## TARGET PROFILE:
Name: ${profileInfo.name}
Headline: ${profileInfo.headline || 'N/A'}
Company: ${profileInfo.company || 'N/A'}

## THEIR RECENT POSTS:
${JSON.stringify(postSummaries, null, 2)}

## SELECTION CRITERIA:
1. **Topical relevance** — Does the post relate to topics where our user can add genuine value or naturally steer toward the campaign goal?
2. **Recency** — Prefer newer posts (comments on old posts look suspicious)
3. **Engagement potential** — Posts with moderate engagement are better than viral posts (our comment won't get lost) or zero-engagement posts (may indicate inactive poster)
4. **Natural conversation entry** — Can we comment authentically without it feeling forced?
5. **Goal alignment** — Does the post topic create a natural segue toward our campaign goal?

## RESPONSE FORMAT:
Return a JSON array of the best 1-3 posts to engage with (ranked best first):
\`\`\`json
[
  {
    "post_id": "the post ID",
    "post_index": 0,
    "engagement_angle": "Brief description of how to angle the comment to add value and subtly connect to our goal",
    "priority": "high" | "medium"
  }
]
\`\`\`

If no posts are suitable for engagement, return an empty array.
Do NOT select posts where a comment would feel forced or off-topic.`;

    try {
        const msg = await client.messages.create({
            model: ANTHROPIC_MODEL,
            max_tokens: 1500,
            messages: [{ role: "user", content: prompt }]
        });

        const fullResponse = msg.content
            .filter(block => block.type === 'text')
            .map(block => block.text)
            .join('\n');

        const jsonMatch = fullResponse.match(/\[[\s\S]*\]/);
        let selectedPosts = [];
        if (jsonMatch) {
            try {
                selectedPosts = JSON.parse(jsonMatch[0]);
            } catch (parseError) {
                logger.warn('Failed to parse post analysis response', { error: parseError.message });
                return { success: false, error: `JSON parse error: ${parseError.message}` };
            }
        }

        logger.info('Post analysis completed', {
            inputTokens: msg.usage?.input_tokens,
            outputTokens: msg.usage?.output_tokens,
            totalPosts: posts.length,
            selectedCount: selectedPosts.length
        });

        return { success: true, selectedPosts };
    } catch (error) {
        logger.error('Post analysis failed', { error: error.message, status: error.status });
        return { success: false, error: error.message };
    }
}

module.exports = { analyzePosts };
