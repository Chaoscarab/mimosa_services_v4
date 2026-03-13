/**
 * Profile Analyzer - Brand Profile Voice Wrapper Generator
 * 
 * Takes professional information + writing samples and generates
 * a comprehensive style summary that serves as the LLM voice wrapper
 * for all subsequent content generation.
 * 
 * Input:  Professional info fields + writing samples
 * Output: Structured style summary (structure, tone, expressions, formatting)
 */

/**
 * @param {Object} client - Anthropic SDK client
 * @param {Object} professionalInfo - { role, targetAudience, goals, achievements }
 * @param {Object} writingSamples - { linkedinPost1, linkedinPost2, linkedinPost3, articleSample, conversationSamples }
 * @param {Object} logger
 * @returns {Promise<{success: boolean, styleSummary?: string, backgroundSummary?: string, error?: string}>}
 */
async function analyzeProfile(client, professionalInfo, writingSamples, logger) {
    const { role, targetAudience, goals, achievements } = professionalInfo;
    const { linkedinPost1, linkedinPost2, linkedinPost3, articleSample, conversationSamples } = writingSamples;

    const prompt = `You are a professional brand voice analyst. Your job is to create a comprehensive voice wrapper that will allow an AI to convincingly imitate this person's writing style and professional knowledge.

You will analyze TWO categories of information:

---

## CATEGORY 1: PROFESSIONAL INFORMATION
This provides the factual context the AI needs to answer questions and engage authentically as this person.

**Profession/Role:**
${role || 'Not provided'}

**Target Audience:**
${targetAudience || 'Not provided'}

**Goals & Methodology:**
${goals || 'Not provided'}

**Key Achievements:**
${achievements || 'Not provided'}

---

## CATEGORY 2: WRITING SAMPLES
These provide the voice, tone, and style the AI must replicate.

**LinkedIn Post 1:**
${linkedinPost1 || 'Not provided'}

---

**LinkedIn Post 2:**
${linkedinPost2 || 'Not provided'}

---

**LinkedIn Post 3:**
${linkedinPost3 || 'Not provided'}

---

**Article/Blog Sample:**
${articleSample || 'Not provided'}

---

**Conversation Examples (how they write in direct messages/chats):**
${conversationSamples || 'Not provided'}

---

## YOUR TASK

Produce TWO outputs:

### OUTPUT 1: BACKGROUND SUMMARY
A concise professional background brief (3-5 paragraphs) that captures who this person is, what they do, their expertise, their goals, and how they position themselves. This will be injected into prompts so the AI knows the factual basis for conversations.

### OUTPUT 2: STYLE SUMMARY
A detailed writing style analysis covering these four categories (with specific examples from samples):

1. **Structure** — Opening patterns, paragraph length, use of lists/numbering, flow and transitions, closing patterns, overall post organization.

2. **Tone & Voice** — Professional vs casual, person usage (first/second/third), contractions, overall vibe, how rapport is built, conversational vs formal differences.

3. **Common Expressions** — Recurring phrases, buzzwords, industry jargon, emoji usage, hashtag usage, call-to-action patterns, signature phrases.

4. **Formatting & Engagement** — ALL CAPS usage, quotes, line breaks/spacing, hooks, engagement prompts, social cues, mobile readability, comment style vs post style.

Format your response exactly as:

===BACKGROUND_SUMMARY===
[background summary here]

===STYLE_SUMMARY===
[style summary here]`;

    try {
        const msg = await client.messages.create({
            model: "claude-sonnet-4-20250514",
            max_tokens: 4000,
            messages: [{ role: "user", content: prompt }]
        });

        const fullResponse = msg.content
            .filter(block => block.type === 'text')
            .map(block => block.text)
            .join('\n');

        // Parse the two sections
        const backgroundMatch = fullResponse.match(/===BACKGROUND_SUMMARY===\s*([\s\S]*?)(?====STYLE_SUMMARY===)/);
        const styleMatch = fullResponse.match(/===STYLE_SUMMARY===\s*([\s\S]*?)$/);

        const backgroundSummary = backgroundMatch ? backgroundMatch[1].trim() : fullResponse;
        const styleSummary = styleMatch ? styleMatch[1].trim() : fullResponse;

        logger.info('Profile analysis completed', {
            inputTokens: msg.usage?.input_tokens,
            outputTokens: msg.usage?.output_tokens,
            hasBackground: !!backgroundMatch,
            hasStyle: !!styleMatch
        });

        return { success: true, styleSummary, backgroundSummary };
    } catch (error) {
        logger.error('Profile analysis failed', { error: error.message, status: error.status });
        return { success: false, error: error.message };
    }
}

module.exports = { analyzeProfile };
