/**
 * Test Comment Generator — generates a single comment on a post
 * in the user's voice using their brand profile (style + background)
 * and a stated engagement intent.
 *
 * This is the wrapper used by the "Test Comment Generation" UI to
 * preview comment quality before enabling automated engagement.
 */

/**
 * @param {Object} client - Anthropic SDK client
 * @param {string} postContent - The full text of the post to comment on
 * @param {Object} postAuthor  - { name, headline }
 * @param {string} styleSummary - Brand-profile style summary
 * @param {string} backgroundSummary - Brand-profile background summary
 * @param {string} intent - User's engagement intent / goal
 * @param {Object} logger
 * @returns {Promise<{success: boolean, comment?: string, error?: string}>}
 */
async function generateTestComment(client, postContent, postAuthor, styleSummary, backgroundSummary, intent, logger, { allowStories = false } = {}) {
    const prompt = `You are writing a LinkedIn comment AS a specific person. You must perfectly match their voice and writing style while adding genuine value to the conversation.

## WHO YOU ARE WRITING AS:
${backgroundSummary}

## YOUR WRITING STYLE (match this exactly):
${styleSummary}

## THE POST YOU ARE COMMENTING ON:
Author: ${postAuthor.name || 'Unknown'} (${postAuthor.headline || ''})
Content:
${postContent}

## ENGAGEMENT INTENT (be subtle — do NOT pitch or sell):
${intent}

## CRITICAL RULES:
1. **Sound human** — This must read like a real person wrote it. Vary sentence length. Use natural language.
2. **Match voice exactly** — Follow the style summary for tone, formatting, expressions, and voice.
3. **Add genuine value** — Reference a specific point from the post. Share a relevant insight or experience.
4. **Be concise** — LinkedIn comments are typically 1-4 sentences. Do not write a mini-essay.
5. **Subtly steer, never pitch** — The comment should naturally open a door toward your intent through genuine conversation, NOT through direct promotion.
6. **No hashtags** in comments unless the style summary specifically shows the person uses them in comments.
7. **No AI tells** — Avoid phrases like "I completely agree", "spot on", "this resonates", "love this take", "couldn't agree more".
8. **NEVER use dashes or hyphens** (-, —, –) to connect thoughts or clauses. Use periods, commas, or just start a new sentence. Dashes are a major AI tell.
9. **Simple vocabulary only** — Write at a 6th-8th grade reading level. Avoid fancy words like "intriguing", "particularly", "leverage", "game-changer", "scalable", "measurable", "trajectory", "nuanced", "implications", "compelling". Use words a normal person would actually say out loud.
10. **Be extremely specific** — Reference exact details from the post (names, numbers, frameworks, specific examples the author mentioned). Never make general statements like "smart strategy" or "this is valuable". Point to the exact thing that caught your eye and explain why in plain language.
11. **No random capitalization** — NEVER capitalize entire words for emphasis (e.g. "HALF", "SEEN", "THIS"). Write in normal sentence case at all times.
12. **No lead-in prefixes** — Never start a comment with "Quick question:" or any similar prefix. Just say what you want to say directly.
13. **Never use the author's name** — Do not address the post author by name (e.g. "Ben," or "Michal,"). LinkedIn comments that start with someone's name look unnatural and scripted. Just start talking about the content.
${!allowStories ? '14. **No fabricated stories or anecdotes** — Do NOT make up personal experiences, stories, or anecdotes. You may reference the post content and share genuine professional insights, but never fabricate a scenario like "I once had a client who…" or "Last week I…" because these are made up and dishonest.' : ''}

Respond with ONLY the comment text. No explanations, no metadata, no quotation marks around the response.`;

    try {
        const msg = await client.messages.create({
            model: 'claude-sonnet-4-20250514',
            max_tokens: 500,
            messages: [{ role: 'user', content: prompt }]
        });

        const comment = msg.content
            .filter(b => b.type === 'text')
            .map(b => b.text)
            .join('\n')
            .trim();

        logger.info('Test comment generated', {
            inputTokens: msg.usage?.input_tokens,
            outputTokens: msg.usage?.output_tokens,
            commentLength: comment.length,
            postAuthor: postAuthor.name
        });

        return { success: true, comment };
    } catch (error) {
        logger.error('Test comment generation failed', { error: error.message });
        return { success: false, error: error.message };
    }
}

module.exports = { generateTestComment };
