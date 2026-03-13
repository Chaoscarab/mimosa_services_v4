/**
 * Sentiment Analyzer - Reply Sentiment Classifier
 * 
 * Analyzes replies to our comments to determine if the response
 * warrants escalation (connection request, follow-up message).
 * 
 * Input:  Our comment, their reply, post context
 * Output: Sentiment classification + recommended action
 */

/**
 * @param {Object} client - Anthropic SDK client
 * @param {string} originalPost - The original LinkedIn post
 * @param {string} ourComment - The comment we posted
 * @param {string} theirReply - The reply to our comment
 * @param {Object} replyAuthor - { name, headline }
 * @param {Object} logger
 * @returns {Promise<{success: boolean, sentiment?: string, action?: string, reasoning?: string, error?: string}>}
 */
async function analyzeSentiment(client, originalPost, ourComment, theirReply, replyAuthor, logger) {
    const prompt = `You are analyzing a LinkedIn conversation to determine sentiment and recommend a next action.

## CONTEXT:
**Original Post (by ${replyAuthor.name}):**
${originalPost}

**Our Comment:**
${ourComment}

**Their Reply to Our Comment:**
${theirReply}

## CLASSIFY THE REPLY:

Analyze the reply sentiment and recommend an action.

**Sentiment categories:**
- "positive_engaged" — They responded warmly, asked a question, showed interest, or continued the conversation enthusiastically
- "positive_neutral" — Polite acknowledgment (thanks, agree, emoji reaction) but not actively engaged
- "neutral" — Generic or ambiguous response
- "negative" — Disagreement, dismissal, or hostility
- "off_topic" — Response unrelated to our comment

**Recommended actions:**
- "send_connection_request" — For positive_engaged: they're interested, time to connect
- "reply_to_deepen" — For positive_neutral: nurture the conversation more before connecting
- "wait_and_monitor" — For neutral: see if the thread develops
- "disengage" — For negative or off_topic: do not pursue

Respond in this exact JSON format:
\`\`\`json
{
  "sentiment": "positive_engaged",
  "action": "send_connection_request",
  "reasoning": "Brief explanation of why this classification and action"
}
\`\`\``;

    try {
        const msg = await client.messages.create({
            model: "claude-sonnet-4-20250514",
            max_tokens: 500,
            messages: [{ role: "user", content: prompt }]
        });

        const fullResponse = msg.content
            .filter(block => block.type === 'text')
            .map(block => block.text)
            .join('\n');

        const jsonMatch = fullResponse.match(/\{[\s\S]*\}/);
        if (!jsonMatch) {
            return { success: false, error: 'No JSON in response' };
        }

        const result = JSON.parse(jsonMatch[0]);

        logger.info('Sentiment analysis completed', {
            inputTokens: msg.usage?.input_tokens,
            outputTokens: msg.usage?.output_tokens,
            sentiment: result.sentiment,
            action: result.action
        });

        return {
            success: true,
            sentiment: result.sentiment,
            action: result.action,
            reasoning: result.reasoning
        };
    } catch (error) {
        logger.error('Sentiment analysis failed', { error: error.message, status: error.status });
        return { success: false, error: error.message };
    }
}

module.exports = { analyzeSentiment };
