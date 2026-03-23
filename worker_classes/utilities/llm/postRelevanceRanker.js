/**
 * Post Relevance Ranker — ranks a list of posts by relevance to
 * the user's professional background and stated engagement intent.
 *
 * Input:  posts[], backgroundSummary, intent
 * Output: ordered array of { index, title, reason, score }
 */

/**
 * @param {Object} client - Anthropic SDK client
 * @param {Array}  posts  - Array of post objects (text, author, etc.)
 * @param {string} backgroundSummary - The user's brand-profile background summary
 * @param {string} intent - Free-text description of engagement intent / goal
 * @param {Object} logger
 * @returns {Promise<{success: boolean, ranked?: Array, error?: string}>}
 */
async function rankPostsByRelevance(client, posts, backgroundSummary, intent, logger) {
    const postList = posts
        .map((p, i) => {
            const authorName = p.author?.name || 'Unknown';
            const authorHeadline = p.author?.headline || '';
            const text = (p.text || '').slice(0, 800);
            return `[${i}] Author: ${authorName} (${authorHeadline})\n${text}`;
        })
        .join('\n---\n');

    const prompt = `You are evaluating LinkedIn posts for engagement relevance.

## WHO IS ENGAGING:
${backgroundSummary}

## ENGAGEMENT INTENT / GOAL:
${intent}

## POSTS TO RANK (indexed 0-${posts.length - 1}):
${postList}

---

Rank ALL posts from most relevant to least relevant for this person to comment on, given their background and stated intent.

Respond with ONLY a valid JSON array. Each element must have:
- "index": the original post index (number)
- "score": relevance score 1-10 (number)
- "reason": one-sentence explanation (string)

Example: [{"index":3,"score":9,"reason":"Directly discusses topics in the user's domain."}]

Return ONLY the JSON array, no markdown fences, no explanation outside the array.`;

    try {
        const msg = await client.messages.create({
            model: 'claude-sonnet-4-20250514',
            max_tokens: 2000,
            messages: [{ role: 'user', content: prompt }]
        });

        const raw = msg.content
            .filter(b => b.type === 'text')
            .map(b => b.text)
            .join('')
            .trim();

        logger.info('Post relevance ranking completed', {
            inputTokens: msg.usage?.input_tokens,
            outputTokens: msg.usage?.output_tokens,
            postCount: posts.length
        });

        // Parse — strip markdown fences if the model wraps them
        const jsonStr = raw.replace(/^```json?\s*/i, '').replace(/\s*```$/i, '');
        const ranked = JSON.parse(jsonStr);

        return { success: true, ranked };
    } catch (error) {
        logger.error('Post relevance ranking failed', { error: error.message });
        return { success: false, error: error.message };
    }
}

module.exports = { rankPostsByRelevance };
