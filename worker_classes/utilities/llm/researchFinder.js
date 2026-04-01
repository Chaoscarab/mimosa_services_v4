/**
 * Research Finder — identifies peer-reviewed research that conflicts
 * with or nuances claims made in a LinkedIn post.
 *
 * Step 1 in the two-step comment generation flow:
 *   1. Find relevant research that contradicts/nuances the post
 *   2. Generate a comment that naturally corrects the poster using that knowledge
 *
 * The LLM draws on its training data (which includes academic literature)
 * to surface real findings. The output is used internally — the actual
 * comment never cites the source directly.
 */

/**
 * @param {Object} client - Anthropic SDK client
 * @param {string} postContent - The LinkedIn post text
 * @param {Object} logger
 * @returns {Promise<{success: boolean, research?: string, error?: string}>}
 */
async function findConflictingResearch(client, postContent, logger) {
    const prompt = `You are an academic research analyst. Read this LinkedIn post and identify ONE specific peer-reviewed study, published research finding, or well-documented industry data that CONFLICTS with, contradicts, or meaningfully nuances a claim or assumption the post makes.

## THE POST:
${postContent}

## YOUR TASK:
1. Identify the post's main claim(s) or assumptions
2. Find ONE real, specific research finding from your knowledge that disagrees with or complicates one of those claims
3. Explain the conflict clearly

## RESPOND IN THIS FORMAT:
POST CLAIM: [the specific claim or assumption from the post]
CONFLICTING RESEARCH: [the study/finding — be specific about who conducted it, what they found, and when if possible]
THE CONFLICT: [1-2 sentences explaining how the research contradicts or nuances the post's claim]
KEY FACT: [the single most interesting counter-fact a commenter could casually mention]

If no credible conflicting research exists for this post, respond with exactly: NO_CONFLICT

IMPORTANT: Only reference research you are confident is real. Do not fabricate studies, authors, or findings.`;

    try {
        const msg = await client.messages.create({
            model: 'claude-sonnet-4-20250514',
            max_tokens: 500,
            messages: [{ role: 'user', content: prompt }]
        });

        const research = msg.content
            .filter(b => b.type === 'text')
            .map(b => b.text)
            .join('\n')
            .trim();

        logger.info('Research finder completed', {
            inputTokens: msg.usage?.input_tokens,
            outputTokens: msg.usage?.output_tokens,
            hasConflict: !research.includes('NO_CONFLICT'),
        });

        if (research.includes('NO_CONFLICT')) {
            return { success: true, research: null };
        }

        return { success: true, research };
    } catch (error) {
        logger.error('Research finder failed', { error: error.message });
        return { success: false, error: error.message };
    }
}

module.exports = { findConflictingResearch };
