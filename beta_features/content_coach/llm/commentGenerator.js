/**
 * Comment Generator - Voice-Matched Engagement Comment Writer
 * 
 * Generates a LinkedIn comment in the user's authentic voice that:
 * - Adds genuine value to the post's conversation
 * - Subtly steers toward the campaign goal
 * - Is indistinguishable from a human-written comment
 * 
 * Input:  Post content, style summary, background, campaign goal, engagement angle
 * Output: Human-like comment text
 */

/**
 * @param {Object} client - Anthropic SDK client
 * @param {string} postContent - The LinkedIn post text being commented on
 * @param {Object} postAuthor - { name, headline }
 * @param {string} styleSummary - Our user's writing style summary
 * @param {string} backgroundSummary - Our user's professional background
 * @param {string} campaignGoal - Campaign objective
 * @param {string} engagementAngle - How to approach the comment (from postAnalyzer)
 * @param {Array} previousComments - Previous comments we've made (to avoid repetition)
 * @param {Object} logger
 * @returns {Promise<{success: boolean, comment?: string, error?: string}>}
 */
async function generateEngagementComment(client, postContent, postAuthor, styleSummary, backgroundSummary, campaignGoal, engagementAngle, previousComments, logger, { allowStories = false } = {}) {
    let previousContext = '';
    if (previousComments && previousComments.length > 0) {
        previousContext = `\n\n## PREVIOUS COMMENTS WE'VE MADE (do NOT repeat similar patterns):\n${previousComments.slice(-5).map((c, i) => `${i + 1}. "${c}"`).join('\n')}`;
    }

    const prompt = `You are writing a LinkedIn comment AS a specific person. You must perfectly match their voice and writing style while adding genuine value to the conversation.

## WHO YOU ARE WRITING AS:
${backgroundSummary}

## YOUR WRITING STYLE (match this exactly):
${styleSummary}

## THE POST YOU ARE COMMENTING ON:
Author: ${postAuthor.name} (${postAuthor.headline || ''})
Content:
${postContent}

## ENGAGEMENT ANGLE:
${engagementAngle}

## UNDERLYING GOAL (be subtle — do NOT pitch or sell):
${campaignGoal}
${previousContext}

## CRITICAL RULES:
1. **Sound human** — This must read like a real person wrote it. Vary sentence length. Use natural language with occasional imperfections.
2. **Match voice exactly** — Follow the style summary for tone, formatting, expressions, and voice. If the person uses contractions, use them. If they don't use emojis, don't use them.
3. **Add genuine value** — Reference a specific point from the post. Share a relevant insight or experience. Do NOT give generic praise like "Great post!" or "Thanks for sharing!"
4. **Be concise** — LinkedIn comments are typically 1-4 sentences. Do not write a mini-essay.
5. **Subtly steer, never pitch** — The comment should naturally open a door toward your goal through genuine conversation, NOT through direct promotion. Think of planting seeds, not closing deals.
6. **No hashtags** in comments unless the style summary specifically shows the person uses them in comments.
7. **No AI tells** — Avoid phrases like "I completely agree", "spot on", "this resonates", "love this take", "couldn't agree more". Write like a real professional, not a LinkedIn bot.
8. **Vary approach** — If previous comments are provided, use a different angle/structure than what you've already written.
9. **NEVER use dashes or hyphens** (-, —, –) to connect thoughts or clauses. Use periods, commas, or just start a new sentence. Dashes are a major AI tell.
10. **Simple vocabulary only** — Write at a 6th-8th grade reading level. Avoid fancy words like "intriguing", "particularly", "leverage", "game-changer", "scalable", "measurable", "trajectory", "nuanced", "implications", "compelling". Use words a normal person would actually say out loud.
11. **Be extremely specific** — Reference exact details from the post (names, numbers, frameworks, specific examples the author mentioned). Never make general statements like "smart strategy" or "this is valuable". Point to the exact thing that caught your eye and explain why in plain language.
12. **No random capitalization** — NEVER capitalize entire words for emphasis (e.g. "HALF", "SEEN", "THIS"). Write in normal sentence case at all times.
13. **No lead-in prefixes** — Never start a comment with "Quick question:" or any similar prefix. Just say what you want to say directly.
14. **Never use the author's name** — Do not address the post author by name (e.g. "Ben," or "Michal,"). LinkedIn comments that start with someone's name look unnatural and scripted. Just start talking about the content.
${!allowStories ? '15. **No fabricated stories or anecdotes** — Do NOT make up personal experiences, stories, or anecdotes. You may reference the post content and share genuine professional insights, but never fabricate a scenario like "I once had a client who…" or "Last week I…" because these are made up and dishonest.' : ''}

Respond with ONLY the comment text. No explanations, no metadata, no quotation marks around the response.`;

    try {
        const msg = await client.messages.create({
            model: "claude-sonnet-4-20250514",
            max_tokens: 500,
            messages: [{ role: "user", content: prompt }]
        });

        const comment = msg.content
            .filter(block => block.type === 'text')
            .map(block => block.text)
            .join('\n')
            .trim();

        logger.info('Engagement comment generated', {
            inputTokens: msg.usage?.input_tokens,
            outputTokens: msg.usage?.output_tokens,
            commentLength: comment.length,
            postAuthor: postAuthor.name
        });

        return { success: true, comment };
    } catch (error) {
        logger.error('Comment generation failed', { error: error.message, status: error.status });
        return { success: false, error: error.message };
    }
}

module.exports = { generateEngagementComment };
