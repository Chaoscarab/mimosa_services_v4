/**
 * Test Comment Generator — generates a single comment on a post
 * using the user's professional background and a stated engagement intent.
 *
 * This is the wrapper used by the "Test Comment Generation" UI to
 * preview comment quality before enabling automated engagement.
 */

const { generateWithFilter } = require('./bannedPhraseFilter');
const { findConflictingResearch } = require('./researchFinder');

function normalizeJsonText(text) {
    const raw = (text || '').trim();
    const noFence = raw
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/i, '')
        .trim();
    const start = noFence.indexOf('{');
    const end = noFence.lastIndexOf('}');
    if (start !== -1 && end !== -1 && end > start) {
        return noFence.slice(start, end + 1);
    }
    return noFence;
}

async function critiqueComment(client, { postContent, comment, intent }) {
    const criticPrompt = `You are a strict quality reviewer for LinkedIn comments.
Score the comment and suggest targeted prompt improvements.

POST:
${postContent}

COMMENT:
${comment}

INTENT:
${intent}

Return ONLY JSON:
{
  "humanness": 0-10,
  "relevance": 0-10,
  "specificity": 0-10,
  "passes": true/false,
  "issues": ["short issue 1", "short issue 2"],
  "promptAdjustments": ["short instruction 1", "short instruction 2"]
}

Rules:
- passes=true only if all three scores are >= 8
- Keep promptAdjustments short and directly usable in a prompt
- No markdown, no code fences`;

    const msg = await client.messages.create({
        model: 'claude-sonnet-4-20250514',
        max_tokens: 400,
        messages: [{ role: 'user', content: criticPrompt }]
    });

    const criticRaw = msg.content
        .filter(b => b.type === 'text')
        .map(b => b.text)
        .join('\n')
        .trim();

    let review;
    try {
        review = JSON.parse(normalizeJsonText(criticRaw));
    } catch {
        review = {
            humanness: 0,
            relevance: 0,
            specificity: 0,
            passes: false,
            issues: ['Critic returned invalid JSON'],
            promptAdjustments: ['Be more specific to the post and avoid generic openings.']
        };
    }
    return review;
}

/**
 * @param {Object} client - Anthropic SDK client
 * @param {string} postContent - The full text of the post to comment on
 * @param {Object} postAuthor  - { name, headline }
 * @param {string} backgroundSummary - Brand-profile background summary
 * @param {string} intent - User's engagement intent / goal
 * @param {Object} logger
 * @returns {Promise<{success: boolean, comment?: string, error?: string}>}
 */
async function generateTestComment(client, postContent, postAuthor, backgroundSummary, intent, logger, { allowStories = false, maxRefinementRounds = 3 } = {}) {
    // Step 1: Find conflicting research
    const researchResult = await findConflictingResearch(client, postContent, logger);
    const researchContext = researchResult.success && researchResult.research
        ? `\n\n## RESEARCH CONTEXT (use this to inform your comment — do NOT cite the study or mention it's from research):\n${researchResult.research}`
        : '';

    const prompt = `You are writing a LinkedIn comment AS a specific person. You must add genuine value to the conversation.

## WHO YOU ARE WRITING AS:
${backgroundSummary}

## THE POST YOU ARE COMMENTING ON:
Author: ${postAuthor.name || 'Unknown'} (${postAuthor.headline || ''})
Content:
${postContent}

## ENGAGEMENT INTENT (be subtle — do NOT pitch or sell):
${intent}
${researchContext}

## CRITICAL RULES:
1. **Sound human** — This must read like a real person wrote it. Vary sentence length. Use natural language.
2. **Do NOT parrot or acknowledge the post** — NEVER open your comment by restating, summarizing, affirming, or calling out something from the post (e.g. "That 34% jump...", "The fact that...", "That stat about...", "The gap gets even wider", "The numbers are real"). Do NOT start with a sentence that agrees with or validates the post. Jump IMMEDIATELY to your own data point or insight as if you're just sharing something you know. Your first sentence should be a standalone fact or observation, not a reaction to the post.
3. **Back them up with supporting evidence** — If research context is provided above, use it to reinforce and strengthen the post's point. Add a supporting data point or fact that agrees with what they're saying. Present the information as something you personally know, not from a study. Do NOT cite any source. This should feel like you're adding weight to their argument, not challenging it. You can end by expressing interest in their experience using a STATEMENT, not a question. Example: "I'd be curious to hear your take on that" or "Would love to know how that lines up with what you're seeing."
4. **Never sound condescending** — Do NOT frame your comment as "actually you're wrong" or "the opposite is true." Never use dismissive qualifiers like "in theory", "can be deceiving though", "actually", "the real challenge isn't X, it's Y." You're a peer having a conversation, not a professor grading their work.
4. **Be concise** — LinkedIn comments are typically 1-4 sentences. Do not write a mini-essay.
5. **Subtly steer, never pitch** — The comment should naturally open a door toward your intent through genuine conversation, NOT through direct promotion.
5. **No hashtags** in comments.
6. **No AI tells** — Avoid these phrases completely, they are BANNED: "I completely agree", "spot on", "this resonates", "love this take", "couldn't agree more", "fascinating", "hits hard", "what strikes me", "caught my eye", "catches my attention", "the real question is", "the real insight", "I've seen this pattern", "I've seen this same pattern", "resonate", "from an operations standpoint", "from a [X] standpoint", "what really catches", "tells the real story".
7. **NEVER use dashes or hyphens** (-, —, –) to connect thoughts or clauses. Use periods, commas, or just start a new sentence. Dashes are a major AI tell.
8. **Simple vocabulary only** — Write at a 6th-8th grade reading level. Avoid fancy words like "intriguing", "particularly", "leverage", "game-changer", "scalable", "measurable", "trajectory", "nuanced", "implications", "compelling", "fascinating", "seamless", "structural", "frameworks". Use words a normal person would actually say out loud.
9. **Be specific but don't parrot** — Your input should be substantive and specific, but don't quote or restate the post's stats, details, or examples back to the author. Add your OWN specific knowledge, opinions, or experiences related to the topic.
10. **No random capitalization** — NEVER capitalize entire words for emphasis (e.g. "HALF", "SEEN", "THIS"). Write in normal sentence case at all times.
11. **No exact numbers or percentages** — NEVER use specific statistics like "20%", "three out of four", "38 different websites", "a third", etc. Instead use vague, natural terms like "most", "quite a few", "a significant number", "the majority", "a big chunk", "a lot of". Real people in LinkedIn comments don't casually cite exact figures.
11. **No lead-in prefixes** — Never start a comment with "Quick question:" or any similar prefix. Just say what you want to say directly.
12. **Never use the author's name** — Do not address the post author by name (e.g. "Ben," or "Michal,"). LinkedIn comments that start with someone's name look unnatural and scripted. Just start talking about the content.
13. **Do NOT always end with a question** — Real people do NOT end every comment with a question. Most of the time, just make your point and stop. Only occasionally ask a question, and when you do, make it short and casual, not a formal "Have you noticed whether..." or "Have you seen data on..." type question. NEVER use the format "Have you [seen/noticed/tracked/found]...?" to end a comment.
14. **Vary comment length randomly** — Do NOT always write 4-5 sentences. Mix it up: sometimes 1 sentence, sometimes 2, sometimes 3. Lean short. A punchy 1-2 sentence comment often performs better than a paragraph. Only go to 3-4 sentences when you genuinely have something meaty to say.
15. **No consultant-speak** — Do not sound like a consultant or analyst. Avoid phrasings like "from a [X] perspective", "the pattern here is", "what this really shows", "the real takeaway". Just talk like a normal person having a conversation, not someone presenting findings.
${!allowStories ? '16. **No fabricated stories or anecdotes** — Do NOT make up personal experiences, stories, or anecdotes. You may reference the post content and share genuine professional insights, but never fabricate a scenario like "I once had a client who…" or "Last week I…" because these are made up and dishonest.' : ''}

Respond with ONLY the comment text. No explanations, no metadata, no quotation marks around the response.`;

    const generateOnce = async () => {
        try {
            let dynamicAdjustments = [];
            let bestComment = '';
            let bestScore = -1;

            for (let round = 1; round <= maxRefinementRounds; round += 1) {
                const adjustedPrompt = `${prompt}${dynamicAdjustments.length ? `\n\n## EXTRA QUALITY ADJUSTMENTS:\n${dynamicAdjustments.map((a, i) => `${i + 1}. ${a}`).join('\n')}` : ''}`;
                const msg = await client.messages.create({
                    model: 'claude-sonnet-4-20250514',
                    max_tokens: 500,
                    messages: [{ role: 'user', content: adjustedPrompt }]
                });

                const comment = msg.content
                    .filter(b => b.type === 'text')
                    .map(b => b.text)
                    .join('\n')
                    .trim();

                const review = await critiqueComment(client, { postContent, comment, intent });
                const score = Number(review.humanness || 0) + Number(review.relevance || 0) + Number(review.specificity || 0);

                if (score > bestScore) {
                    bestScore = score;
                    bestComment = comment;
                }

                logger.info('Test comment refinement round', {
                    round,
                    score,
                    passes: !!review.passes,
                    issues: review.issues || [],
                    postAuthor: postAuthor?.name
                });

                if (review.passes) {
                    return { success: true, comment };
                }

                dynamicAdjustments = (review.promptAdjustments || []).slice(0, 4);
            }

            logger.info('Test comment generated after max refinement rounds', {
                rounds: maxRefinementRounds,
                bestScore,
                commentLength: bestComment.length,
                postAuthor: postAuthor?.name
            });

            return { success: true, comment: bestComment };
        } catch (error) {
            logger.error('Test comment generation failed', { error: error.message });
            return { success: false, error: error.message };
        }
    };

    return generateWithFilter(generateOnce, logger, {
        authorName: postAuthor?.name,
        client,
        postContent,
    });
}

module.exports = { generateTestComment };
