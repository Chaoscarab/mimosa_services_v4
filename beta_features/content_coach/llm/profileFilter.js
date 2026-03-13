/**
 * Profile Filter - Search Result Relevance Scorer
 * 
 * Takes SN search results + audience description + campaign goal
 * and returns only profiles that are genuinely relevant targets.
 * 
 * Input:  Array of search result profiles, audience description, campaign goal
 * Output: Filtered array of profile IDs with relevance reasoning
 */

/**
 * @param {Object} client - Anthropic SDK client
 * @param {Array} profiles - Array of SN search result profiles
 * @param {string} audienceDescription - Target audience description
 * @param {string} campaignGoal - Campaign objective
 * @param {Object} logger
 * @returns {Promise<{success: boolean, relevantProfiles?: Array, error?: string}>}
 */
async function filterProfiles(client, profiles, audienceDescription, campaignGoal, logger) {
    // Trim profile data to only what the LLM needs for relevance scoring
    const profileSummaries = profiles.map(p => ({
        id: p.id,
        name: p.name,
        headline: p.headline || '',
        summary: p.summary ? p.summary.substring(0, 500) : '',
        location: p.location || '',
        current_positions: (p.current_positions || []).map(pos => ({
            company: pos.company,
            role: pos.role,
            industry: pos.industry
        })),
        network_distance: p.network_distance,
        open_profile: p.open_profile,
        recent_posts_count: p.recent_posts_count || 0
    }));

    const prompt = `You are a LinkedIn outreach strategist. Evaluate each profile below for relevance to the target audience and campaign goal. Only select profiles that are genuinely good engagement targets.

## TARGET AUDIENCE:
${audienceDescription}

## CAMPAIGN GOAL:
${campaignGoal}

## PROFILES TO EVALUATE:
${JSON.stringify(profileSummaries, null, 2)}

## EVALUATION CRITERIA:
- Does their role/headline match the target audience?
- Does their industry align with the campaign goal?
- Would engaging with this person plausibly lead toward the campaign goal?
- Do they have recent post activity (better for comment engagement)?
- Prioritize profiles with recent_posts_count > 0

## RESPONSE FORMAT:
Return a JSON array of objects for ONLY the relevant profiles:
\`\`\`json
[
  {
    "id": "profile_id",
    "relevance": "high" | "medium",
    "reason": "Brief reason why this profile is a good target"
  }
]
\`\`\`

If no profiles are relevant, return an empty array: []
Only include profiles with "high" or "medium" relevance. Do not include low-relevance profiles.`;

    try {
        const msg = await client.messages.create({
            model: "claude-sonnet-4-20250514",
            max_tokens: 2000,
            messages: [{ role: "user", content: prompt }]
        });

        const fullResponse = msg.content
            .filter(block => block.type === 'text')
            .map(block => block.text)
            .join('\n');

        // Extract JSON array from response
        const jsonMatch = fullResponse.match(/\[[\s\S]*\]/);
        let relevantProfiles = [];
        if (jsonMatch) {
            try {
                relevantProfiles = JSON.parse(jsonMatch[0]);
            } catch (parseError) {
                logger.warn('Failed to parse profile filter response', { error: parseError.message });
                return { success: false, error: `JSON parse error: ${parseError.message}` };
            }
        }

        logger.info('Profile filtering completed', {
            inputTokens: msg.usage?.input_tokens,
            outputTokens: msg.usage?.output_tokens,
            totalProfiles: profiles.length,
            relevantCount: relevantProfiles.length,
            highRelevance: relevantProfiles.filter(p => p.relevance === 'high').length,
            mediumRelevance: relevantProfiles.filter(p => p.relevance === 'medium').length
        });

        return { success: true, relevantProfiles };
    } catch (error) {
        logger.error('Profile filtering failed', { error: error.message, status: error.status });
        return { success: false, error: error.message };
    }
}

module.exports = { filterProfiles };
