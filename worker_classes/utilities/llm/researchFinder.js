/**
 * Research Finder — identifies interesting data or research that supports
 * and reinforces claims made in a LinkedIn post.
 *
 * Step 1 in the two-step comment generation flow:
 *   1. Find relevant research or data that backs up the post's claims
 *   2. Generate a comment that naturally brings that supporting evidence into the conversation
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
const ANTHROPIC_MODEL = process.env.ANTHROPIC_MODEL || 'claude-3-5-sonnet-latest';

async function findConflictingResearch(client, postContent, logger) {
    const prompt = `You are an academic research analyst. Read this LinkedIn post and identify ONE specific peer-reviewed study, published research finding, or well-documented industry data that SUPPORTS and REINFORCES the post's main claim. This should be data that backs up what the author is saying, adds credibility to their point, or provides additional evidence that strengthens their argument.

## THE POST:
${postContent}

## YOUR TASK:
1. Identify the post's main claim(s) or assumptions
2. Find ONE real, specific research finding that agrees with, supports, or reinforces one of those claims. The research should make the post's argument stronger or show that the data backs up what they're saying.
3. Explain why this evidence is compelling

## RESPOND IN THIS FORMAT:
POST CLAIM: [the specific claim or assumption from the post]
SUPPORTING RESEARCH: [the study/finding — be specific about who conducted it, what they found, and when if possible]
WHY IT MATTERS: [1-2 sentences explaining how this research backs up or strengthens the post's claim]
KEY FACT: [the single most interesting supporting fact a commenter could casually bring up in conversation — do NOT include specific percentages, fractions, or exact numbers. Use vague terms like "most", "a significant number", "quite a few", "the majority", etc.]

If no credible supporting research exists for this post, respond with exactly: NO_CONFLICT

IMPORTANT: Only reference research you are confident is real. Do not fabricate studies, authors, or findings.`;

    try {
        const msg = await client.messages.create({
            model: ANTHROPIC_MODEL,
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
