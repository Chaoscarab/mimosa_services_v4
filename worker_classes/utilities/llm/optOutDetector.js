/**
 * LLM-powered opt-out signal detection.
 * Analyzes message text for opt-out/disengagement signals using Claude.
 */

/**
 * Detect opt-out signals in message text using Claude LLM.
 * @param {Object} client - Anthropic SDK client instance
 * @param {string} messageText - The message text to analyze
 * @param {Object} logger - Logger instance
 * @returns {Promise<{isOptOut: boolean, confidence: number, reason: string}>}
 */
async function detectOptOut(client, messageText, logger) {
    if (!messageText || typeof messageText !== 'string' || messageText.trim().length === 0) {
        return { isOptOut: false, confidence: 0, reason: 'empty_message' };
    }

    const prompt = `You are analyzing a LinkedIn message or reply for opt-out signals. Determine if the sender is requesting to stop receiving messages, connection requests, or any further contact.

Opt-out signals include (but are not limited to):
- Explicit requests: "stop", "unsubscribe", "remove me", "don't contact me", "leave me alone"
- Polite declines: "not interested", "no thanks", "please don't reach out again"
- Hostile responses: angry or threatening language about unwanted messages
- Professional declines: "I'm not looking for this", "this isn't relevant to me"
- Regulatory references: "GDPR", "CAN-SPAM", "do not contact"

NOT opt-out signals:
- Simple "no" to a specific question (without broader opt-out intent)
- Asking for more information
- Negotiating or counter-offering
- Out-of-office or auto-replies without opt-out language

Message to analyze:
"${messageText.replace(/"/g, '\\"')}"

Respond in exactly this JSON format, nothing else:
{"isOptOut": true/false, "confidence": 0.0-1.0, "reason": "brief explanation"}`;

    try {
        const msg = await client.messages.create({
            model: "claude-sonnet-4-20250514",
            max_tokens: 150,
            messages: [{ role: "user", content: prompt }]
        });

        const responseText = msg.content
            .filter(block => block.type === 'text')
            .map(block => block.text)
            .join('');

        const result = JSON.parse(responseText);
        
        logger.info('Opt-out detection result', {
            isOptOut: result.isOptOut,
            confidence: result.confidence,
            reason: result.reason,
            inputTokens: msg.usage?.input_tokens,
            outputTokens: msg.usage?.output_tokens
        });

        return {
            isOptOut: Boolean(result.isOptOut),
            confidence: Number(result.confidence) || 0,
            reason: String(result.reason || '')
        };
    } catch (error) {
        logger.error('Opt-out detection failed', { error: error.message });
        // Fail open — if detection fails, don't block the action
        return { isOptOut: false, confidence: 0, reason: `detection_error: ${error.message}` };
    }
}

module.exports = { detectOptOut };
