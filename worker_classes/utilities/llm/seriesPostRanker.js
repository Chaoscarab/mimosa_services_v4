/**
 * Series Post Ranker — rates a batch of posts for engagement relevance,
 * returning {id, rating, authorId} for each post so the caller can filter
 * and de-duplicate before generating comments.
 */

/**
 * @param {Object} client  - Anthropic SDK client
 * @param {Array}  posts   - Array of post objects with id, text, author, etc.
 * @param {string} backgroundSummary - User's professional background
 * @param {string} intent  - Engagement goal
 * @param {Object} logger
 * @returns {Promise<{success: boolean, ratings?: Array<{id: string, rating: number, authorId: string}>, error?: string}>}
 */
async function ratePostsForSeries(client, posts, backgroundSummary, intent, logger) {
    const postList = posts
        .map((p) => {
            const authorName = p.author?.name || 'Unknown';
            const authorHeadline = p.author?.headline || '';
            const authorId = p.author?.public_identifier || p.author?.id || 'unknown';
            const text = (p.text || '').slice(0, 800);
            return `POST_ID: ${p.id}\nAUTHOR_ID: ${authorId}\nAuthor: ${authorName} (${authorHeadline})\n${text}`;
        })
        .join('\n---\n');

    const prompt = `You are evaluating LinkedIn posts for engagement relevance.

## WHO IS ENGAGING:
${backgroundSummary}

## ENGAGEMENT INTENT / GOAL:
${intent}

## POSTS TO RATE:
${postList}

---

Rate EVERY post on a scale of 1-10 for how relevant and valuable it would be for this person to comment on, given their background and intent.

**Scoring guide:**
- 9-10: Perfect match — directly in this person's domain, high engagement value
- 7-8: Strong match — closely related topic, good engagement opportunity
- 5-6: Moderate — somewhat related but not ideal
- 1-4: Weak — off-topic, low-quality, or not worth engaging with

Respond with ONLY a valid JSON array. Each element must have:
- "id": the POST_ID string (copy exactly)
- "rating": relevance score 1-10 (number)
- "authorId": the AUTHOR_ID string (copy exactly)

Example: [{"id":"urn:li:activity:123","rating":9,"authorId":"john-doe"}]

Return ONLY the JSON array, no markdown fences, no extra text.`;

    try {
        const msg = await client.messages.create({
            model: 'claude-sonnet-4-20250514',
            max_tokens: 4000,
            messages: [{ role: 'user', content: prompt }]
        });

        const raw = msg.content
            .filter(b => b.type === 'text')
            .map(b => b.text)
            .join('')
            .trim();

        logger.info('Series post rating completed', {
            inputTokens: msg.usage?.input_tokens,
            outputTokens: msg.usage?.output_tokens,
            postCount: posts.length
        });

        const jsonStr = raw.replace(/^```json?\s*/i, '').replace(/\s*```$/i, '');
        const ratings = JSON.parse(jsonStr);

        return { success: true, ratings };
    } catch (error) {
        logger.error('Series post rating failed', { error: error.message });
        return { success: false, error: error.message };
    }
}

/**
 * Filter and de-duplicate rated posts:
 *  - Keep only posts with rating > threshold (default 7)
 *  - When multiple posts share the same authorId, keep the highest-rated one
 *  - Sort by rating descending
 *
 * @param {Array<{id: string, rating: number, authorId: string}>} ratings
 * @param {number} threshold
 * @returns {Array<{id: string, rating: number, authorId: string}>}
 */
function filterAndDeduplicate(ratings, threshold = 7) {
    // Filter by threshold
    const passing = ratings.filter(r => r.rating > threshold);

    // De-duplicate by authorId — keep highest rated per author
    const byAuthor = new Map();
    for (const r of passing) {
        const existing = byAuthor.get(r.authorId);
        if (!existing || r.rating > existing.rating) {
            byAuthor.set(r.authorId, r);
        }
    }

    // Sort descending by rating
    return Array.from(byAuthor.values()).sort((a, b) => b.rating - a.rating);
}

module.exports = { ratePostsForSeries, filterAndDeduplicate };
