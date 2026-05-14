function compactProfile(profile) {
    if (!profile || typeof profile !== 'object') {
        return {};
    }

    return {
        first_name: profile.first_name || null,
        last_name: profile.last_name || null,
        headline: profile.headline || null,
        location: profile.location || null,
        occupation: profile.occupation || null,
        summary: profile.summary || null,
        current_company: Array.isArray(profile.experiences) && profile.experiences.length > 0
            ? profile.experiences[0]?.company || null
            : null
    };
}

function enforceMaxLength(text, maxChars) {
    if (!text) return '';
    const trimmed = String(text).replace(/\s+/g, ' ').trim();
    if (trimmed.length <= maxChars) return trimmed;

    const clipped = trimmed.slice(0, maxChars);
    const lastPunctuation = Math.max(clipped.lastIndexOf('.'), clipped.lastIndexOf('!'), clipped.lastIndexOf('?'));
    if (lastPunctuation > Math.floor(maxChars * 0.6)) {
        return clipped.slice(0, lastPunctuation + 1).trim();
    }

    const lastSpace = clipped.lastIndexOf(' ');
    return (lastSpace > 0 ? clipped.slice(0, lastSpace) : clipped).trim();
}

async function generateConnectionRequestMessage(client, ownProfile, targetProfile, logger, { maxChars = 300 } = {}) {
    if (!client) {
        return { success: false, error: 'LLM client is not initialized' };
    }

    const me = compactProfile(ownProfile);
    const target = compactProfile(targetProfile);

    const prompt = `You are writing a LinkedIn connection request note.\n\nYour rules:\n- Maximum ${maxChars} characters.\n- 1 to 3 short sentences.\n- No hashtags.\n- No markdown.\n- No emoji.\n- Friendly, human, and specific.\n- Mention one plausible professional connection point between the sender and recipient.\n- Do not invent facts beyond the profile snippets.\n- Return ONLY the final message text.\n\nSender profile:\n${JSON.stringify(me, null, 2)}\n\nRecipient profile:\n${JSON.stringify(target, null, 2)}`;

    try {
        const msg = await client.messages.create({
            model: 'claude-sonnet-4-20250514',
            max_tokens: 200,
            messages: [
                {
                    role: 'user',
                    content: prompt
                }
            ]
        });

        const rawMessage = msg.content
            .filter(block => block.type === 'text')
            .map(block => block.text)
            .join('\n')
            .trim();

        const finalMessage = enforceMaxLength(rawMessage, maxChars);

        if (!finalMessage) {
            return { success: false, error: 'LLM returned empty message' };
        }

        logger.info('Connection request message generated', {
            inputTokens: msg.usage?.input_tokens,
            outputTokens: msg.usage?.output_tokens,
            length: finalMessage.length,
            maxChars
        });

        return { success: true, message: finalMessage };
    } catch (error) {
        logger.error('Failed generating connection request message', {
            error: error.message,
            status: error.status
        });
        return { success: false, error: error.message };
    }
}

module.exports = { compactProfile, generateConnectionRequestMessage };