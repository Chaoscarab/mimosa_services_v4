/**
 * Conversation Manager - Follow-Up Message & Summary Generator
 * 
 * Handles two jobs:
 * 1. Generate follow-up messages after connection acceptance, using full
 *    interaction history to steer toward video call
 * 2. Generate interaction summaries for the client before meetings
 * 
 * Input:  Full conversation context (profile, voice, post, comments, replies)
 * Output: Follow-up message or interaction summary
 */

/**
 * Generate a follow-up message after connection acceptance.
 * 
 * @param {Object} client - Anthropic SDK client
 * @param {string} styleSummary - User's writing style
 * @param {string} backgroundSummary - User's professional background
 * @param {string} campaignGoal - Campaign objective
 * @param {Object} lead - { name, headline, company }
 * @param {Object} interactionHistory - { originalPost, ourComment, theirReply, additionalMessages[] }
 * @param {Object} logger
 * @returns {Promise<{success: boolean, message?: string, error?: string}>}
 */
async function generateConversationMessage(client, styleSummary, backgroundSummary, campaignGoal, lead, interactionHistory, logger) {
    const { originalPost, ourComment, theirReply, additionalMessages } = interactionHistory;

    let messageThread = '';
    if (additionalMessages && additionalMessages.length > 0) {
        messageThread = `\n\n**Subsequent Messages:**\n${additionalMessages.map((m, i) => 
            `${m.sender}: ${m.text}`
        ).join('\n')}`;
    }

    const prompt = `You are writing a LinkedIn message AS a specific person. This is a follow-up after a connection was accepted, originating from a comment engagement.

## WHO YOU ARE WRITING AS:
${backgroundSummary}

## YOUR WRITING STYLE (match this — especially conversational tone):
${styleSummary}

## THE LEAD:
Name: ${lead.name}
Title: ${lead.headline || 'N/A'}
Company: ${lead.company || 'N/A'}

## INTERACTION HISTORY:
**The Original Post (by ${lead.name}):**
${originalPost}

**Our Comment on Their Post:**
${ourComment}

**Their Reply:**
${theirReply || 'No direct reply — they accepted connection request'}
${messageThread}

## YOUR GOAL:
${campaignGoal}

**Ultimate objective: Secure a video call with this lead.**

## RULES:
1. **Reference the interaction** — Acknowledge how you connected (their post, the conversation). This makes it personal and authentic.
2. **Match conversational voice** — Use the style summary's guidance for message/chat tone, not post tone. Be warmer and more direct than a published post.
3. **Progress naturally** — Don't jump straight to "let's hop on a call". Build the conversation. Share a relevant insight, ask a thoughtful question, find common ground.
4. **One step at a time** — If this is the first DM, focus on establishing rapport. If there's already a message thread, advance toward the call naturally.
5. **Be concise** — LinkedIn messages should be 2-5 sentences. Not a wall of text.
6. **No AI tells** — Sound like a real person. No "I hope this message finds you well" or "I'd love to pick your brain".

Respond with ONLY the message text. No quotation marks, no explanations.`;

    try {
        const msg = await client.messages.create({
            model: "claude-sonnet-4-20250514",
            max_tokens: 500,
            messages: [{ role: "user", content: prompt }]
        });

        const message = msg.content
            .filter(block => block.type === 'text')
            .map(block => block.text)
            .join('\n')
            .trim();

        logger.info('Follow-up message generated', {
            inputTokens: msg.usage?.input_tokens,
            outputTokens: msg.usage?.output_tokens,
            messageLength: message.length,
            leadName: lead.name,
            hasExistingThread: !!(additionalMessages && additionalMessages.length > 0)
        });

        return { success: true, message };
    } catch (error) {
        logger.error('Follow-up message generation failed', { error: error.message, status: error.status });
        return { success: false, error: error.message };
    }
}

/**
 * Generate a summary of all interactions with a lead for the client.
 * Sent to the client before a scheduled video call.
 * 
 * @param {Object} client - Anthropic SDK client
 * @param {Object} lead - { name, headline, company, location, summary }
 * @param {Object} interactions - { originalPost, ourComment, theirReply, messages[], connectionDate }
 * @param {string} campaignGoal
 * @param {Object} logger
 * @returns {Promise<{success: boolean, summary?: string, error?: string}>}
 */
async function generateInteractionSummary(client, lead, interactions, campaignGoal, logger) {
    const prompt = `Produce a concise briefing document for a client who is about to have a video call with a lead. The client needs to understand who this person is, how the relationship started, and what's been discussed.

## LEAD PROFILE:
Name: ${lead.name}
Title: ${lead.headline || 'N/A'}
Company: ${lead.company || 'N/A'}
Location: ${lead.location || 'N/A'}
About: ${lead.summary ? lead.summary.substring(0, 1000) : 'N/A'}

## CAMPAIGN GOAL:
${campaignGoal}

## INTERACTION TIMELINE:

**Initial Engagement:**
- Their post: "${interactions.originalPost ? interactions.originalPost.substring(0, 500) : 'N/A'}"
- Our comment: "${interactions.ourComment || 'N/A'}"
- Their reply: "${interactions.theirReply || 'No reply'}"

**Connection:** ${interactions.connectionDate || 'Date unknown'}

**Message Thread:**
${(interactions.messages || []).map(m => `- ${m.sender} (${m.date || 'unknown'}): ${m.text}`).join('\n') || 'No messages exchanged'}

## FORMAT:
Produce a brief (under 300 words) that includes:
1. **Who they are** — 2-3 sentence summary of the lead
2. **How you connected** — Brief timeline of engagement
3. **Key talking points** — What topics resonated, what they care about
4. **Suggested approach** — How to steer the call toward the campaign goal
5. **Things to avoid** — Any sensitivities or topics that didn't land well`;

    try {
        const msg = await client.messages.create({
            model: "claude-sonnet-4-20250514",
            max_tokens: 1500,
            messages: [{ role: "user", content: prompt }]
        });

        const summary = msg.content
            .filter(block => block.type === 'text')
            .map(block => block.text)
            .join('\n')
            .trim();

        logger.info('Interaction summary generated', {
            inputTokens: msg.usage?.input_tokens,
            outputTokens: msg.usage?.output_tokens,
            leadName: lead.name
        });

        return { success: true, summary };
    } catch (error) {
        logger.error('Interaction summary generation failed', { error: error.message, status: error.status });
        return { success: false, error: error.message };
    }
}

module.exports = { generateConversationMessage, generateInteractionSummary };
