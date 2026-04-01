/**
 * Research Finder — identifies interesting data, different angles, or
 * nuances related to claims made in a LinkedIn post.
 *
 * Step 1 in the two-step comment generation flow:
 *   1. Find relevant research or data that adds a different angle to the post
 *   2. Generate a comment that naturally brings that perspective into the conversation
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
    const prompt = `You are an academic research analyst. Read this LinkedIn post and identify ONE specific peer-reviewed study, published research finding, or well-documented industry data that adds a DIFFERENT ANGLE to the post's main claim. This could be data that complicates the picture, adds an unexpected wrinkle, shows the topic from a different side, or reveals something the post doesn't mention.

## THE POST:
${postContent}

## YOUR TASK:
1. Identify the post's main claim(s) or assumptions
2. Find ONE real, specific research finding that adds depth, a wrinkle, or a different angle to one of those claims. It does NOT have to contradict the post. It can agree with part of it while showing something the post missed, or it can add context that makes the picture more interesting.
3. Explain what makes this angle interesting

## RESPOND IN THIS FORMAT:
POST CLAIM: [the specific claim or assumption from the post]
RELATED RESEARCH: [the study/finding — be specific about who conducted it, what they found, and when if possible]
THE ANGLE: [1-2 sentences explaining how this research adds a different or deeper perspective to the post's claim]
KEY FACT: [the single most interesting fact a commenter could casually bring up in conversation]

If no credible related research exists for this post, respond with exactly: NO_CONFLICT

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
