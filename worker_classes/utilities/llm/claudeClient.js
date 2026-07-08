const Anthropic = require('@anthropic-ai/sdk');
const { generateWithFilter } = require('./bannedPhraseFilter');
const { findConflictingResearch } = require('./researchFinder');

const ANTHROPIC_MODEL = process.env.ANTHROPIC_MODEL || 'claude-3-5-sonnet-latest';

/**
 * Create a per-worker Anthropic client instance.
 * Each worker thread gets its own lightweight, stateless client.
 */
function createAnthropicClient() {
    return new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY || '' });
}

/**
 * Generate a writing style summary from three text samples.
 * @param {Object} client - Anthropic SDK client instance
 * @param {string} textSample1 - First writing sample
 * @param {string} textSample2 - Second writing sample
 * @param {string} textSample3 - Third writing sample
 * @param {Object} logger - Logger instance
 * @returns {Promise<{success: boolean, summary?: string, error?: string}>}
 */
async function generateStyleSummary(client, textSample1, textSample2, textSample3, logger) {
    const prompt = `You are a professional writing style analyst. Analyze the following three writing samples from the same author and produce a detailed style summary that could be used to replicate their writing voice.

Your analysis should cover these four categories:

1. **Structure** - How posts are organized: opening patterns, paragraph length, use of lists/numbering, formatting patterns, flow and transitions, closing patterns.

2. **Tone & Voice** - Professional vs casual, first/second/third person usage, use of contractions, overall vibe, how rapport is built with the reader.

3. **Common Expressions** - Recurring phrases, buzzwords, industry jargon, emoji usage, hashtag usage, calls-to-action patterns.

4. **Formatting & Engagement** - Use of ALL CAPS, quotes, line breaks and spacing, hooks and engagement prompts, social cues, mobile readability.

---

**SAMPLE 1:**
${textSample1}

---

**SAMPLE 2:**
${textSample2}

---

**SAMPLE 3:**
${textSample3}

---

Provide a comprehensive, structured style summary that another AI could use as a reference to write new content matching this author's voice. Be specific and cite examples from the samples.`;

    try {
        const msg = await client.messages.create({
            model: ANTHROPIC_MODEL,
            max_tokens: 2000,
            messages: [
                {
                    role: "user",
                    content: prompt
                }
            ]
        });

        const summary = msg.content
            .filter(block => block.type === 'text')
            .map(block => block.text)
            .join('\n');

        logger.info('Style summary generated successfully', {
            inputTokens: msg.usage?.input_tokens,
            outputTokens: msg.usage?.output_tokens
        });

        return { success: true, summary };
    } catch (error) {
        logger.error('Failed to generate style summary', {
            error: error.message,
            status: error.status
        });
        return { success: false, error: error.message };
    }
}

/**
 * Generate a LinkedIn comment for a given post.
 * @param {Object} client - Anthropic SDK client instance
 * @param {string} postContent - The LinkedIn post to comment on
 * @param {string[]} chatHistory - Recent comments/messages for additional context
 * @param {Object} logger - Logger instance
 * @returns {Promise<{success: boolean, comment?: string, error?: string}>}
 */
async function generateComment(client, postContent, chatHistory, logger, { allowStories = false } = {}) {
    let historyContext = '';
    if (chatHistory && chatHistory.length > 0) {
        historyContext = `\n\n**RECENT COMMENTS/MESSAGES BY THIS USER (for additional voice reference):**\n${chatHistory.map((msg, i) => `${i + 1}. ${msg}`).join('\n')}`;
    }

    // Step 1: Find conflicting research
    const researchResult = await findConflictingResearch(client, postContent, logger);
    const researchContext = researchResult.success && researchResult.research
        ? `\n\n**RESEARCH CONTEXT (use this to inform your comment — do NOT cite the study or mention it's from research):**\n${researchResult.research}`
        : '';

    const prompt = `You are a LinkedIn engagement specialist. Your task is to write a natural comment on a LinkedIn post.
${historyContext}
${researchContext}

**LINKEDIN POST TO COMMENT ON:**
${postContent}

---

Write a natural, engaging comment on the above post that:
- Do NOT parrot or acknowledge the post content. NEVER open by restating, summarizing, or calling out something from the post. Jump straight to your own take.
- If research context is provided above, use it to share a different perspective or interesting wrinkle on the topic. You can agree with parts of the post while adding something the post didn't consider. Present the information as something you personally know, not from a study. Do NOT cite any source. Then end by expressing interest in the poster's opinion on your angle using a STATEMENT, not a question. Example: "I'd be curious to hear your take on that" or "Would love to know how that lines up with what you're seeing." If no research context is provided, still add a substantive opinion or insight.
- Never sound condescending. Do NOT frame your comment as if the poster is wrong. Never use dismissive qualifiers like "in theory", "can be deceiving though", "actually", "the real challenge isn't X, it's Y." You're a peer having a conversation, not correcting anyone.
- Is an appropriate length for a LinkedIn comment (typically 1-4 sentences)
- Does NOT use hashtags
- Feels authentic and human, not AI-generated
- NEVER use dashes or hyphens (-, —, –) to connect thoughts. Use periods or commas instead. Dashes are a major AI tell.
- Use simple, everyday vocabulary. Write at a 6th-8th grade reading level. Avoid words like "intriguing", "particularly", "leverage", "game-changer", "scalable", "measurable", "trajectory", "nuanced", "fascinating", "seamless", "structural", "frameworks". Write like a normal person talks.
- Be specific but don't parrot. Your input should be substantive, but don't quote or restate the post's stats back to the author. Add your OWN knowledge or opinions related to the topic.
- NEVER capitalize entire words for emphasis (e.g. "HALF", "SEEN", "THIS"). Write in normal sentence case at all times.
- Never start a comment with "Quick question:" or any similar lead-in prefix. Just state your thought directly.
- Do NOT address the post author by name (e.g. "Ben," or "Michal,"). Just start talking about the content.
- BANNED phrases (never use any of these): "spot on", "hits hard", "fascinating", "what strikes me", "caught my eye", "catches my attention", "the real question is", "the real insight", "I've seen this pattern", "resonate", "from a [X] standpoint", "tells the real story".
- Do NOT always end with a question. Most comments should just make a point and stop. Only occasionally ask a question, and keep it short and casual. NEVER end with "Have you [seen/noticed/tracked/found]...?" format questions.
- Vary length randomly. Sometimes write 1 sentence, sometimes 2, sometimes 3. Lean short. Do NOT default to 4-5 sentences every time.
- No consultant-speak. Avoid "from a [X] perspective", "the pattern here is", "what this really shows". Talk like a normal person, not an analyst.
${!allowStories ? '- Do NOT make up personal experiences, stories, or anecdotes. Never fabricate scenarios like "I once had a client who…" or "Last week I…" because these are dishonest.' : ''}

Respond with ONLY the comment text, no explanations or metadata.`;

    const generateOnce = async () => {
        try {
            const msg = await client.messages.create({
                model: ANTHROPIC_MODEL,
                max_tokens: 500,
                messages: [
                    {
                        role: "user",
                        content: prompt
                    }
                ]
            });

            const comment = msg.content
                .filter(block => block.type === 'text')
                .map(block => block.text)
                .join('\n')
                .trim();

            logger.info('Comment generated successfully', {
                inputTokens: msg.usage?.input_tokens,
                outputTokens: msg.usage?.output_tokens
            });

            return { success: true, comment };
        } catch (error) {
            logger.error('Failed to generate comment', {
                error: error.message,
                status: error.status
            });
            return { success: false, error: error.message };
        }
    };

    return generateWithFilter(generateOnce, logger, {
        client,
        postContent,
    });
}

module.exports = {
    createAnthropicClient,
    generateStyleSummary,
    generateComment
};
