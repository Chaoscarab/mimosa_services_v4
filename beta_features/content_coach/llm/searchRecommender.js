/**
 * Search Recommender - LLM-Powered SN Search Parameter Generator
 * 
 * Takes a natural-language target audience description + campaign goal,
 * along with the SN search Zod schema, and returns recommended
 * Sales Navigator search parameters.
 * 
 * Input:  Audience description, campaign goal, SN search schema
 * Output: Recommended SN search form parameters (JSON)
 */

// SN People Search schema reference for the LLM
const SN_SEARCH_SCHEMA = `
Sales Navigator People Search Parameters (all optional):
{
  "api": "sales_navigator",      // REQUIRED: always "sales_navigator"
  "category": "people",           // REQUIRED: always "people"
  "keywords": "string",           // Free text search keywords
  "saved_search_id": "string",    // ID of a saved search
  "location": {                   // Geographic targeting
    "include": [{"id": "string", "name": "string"}],
    "exclude": [{"id": "string", "name": "string"}]
  },
  "industry": {                   // Industry targeting
    "include": [{"id": "string", "name": "string"}],
    "exclude": [{"id": "string", "name": "string"}]
  },
  "first_name": "string",
  "last_name": "string",
  "tenure": [{"min": number, "max": number}],  // Years in current company
  "groups": [{"id": "string", "name": "string"}],
  "profile_language": ["string"],  // ISO 639-1 codes (e.g., "en", "es")
  "company": {
    "include": [{"id": "string", "name": "string"}],
    "exclude": [{"id": "string", "name": "string"}]
  },
  "company_headcount": [{"min": number, "max": number}],
  "company_type": ["string"],     // "PUBLIC", "PRIVATE", "NON_PROFIT", etc.
  "company_location": {
    "include": [{"id": "string", "name": "string"}],
    "exclude": [{"id": "string", "name": "string"}]
  },
  "tenure_at_company": [{"min": number, "max": number}],
  "past_company": {
    "include": [{"id": "string", "name": "string"}],
    "exclude": [{"id": "string", "name": "string"}]
  },
  "function": {
    "include": [{"id": "string", "name": "string"}],
    "exclude": [{"id": "string", "name": "string"}]
  },
  "role": {                       // Job title/role targeting
    "include": [{"id": "string", "name": "string"}],
    "exclude": [{"id": "string", "name": "string"}]
  },
  "tenure_at_role": [{"min": number, "max": number}],
  "seniority": {
    "include": ["string"],        // "OWNER", "CXO", "VP", "DIRECTOR", "MANAGER", "SENIOR", "ENTRY"
    "exclude": ["string"]
  },
  "past_role": {
    "include": [{"id": "string", "name": "string"}],
    "exclude": [{"id": "string", "name": "string"}]
  },
  "network_distance": [number],   // [2] for 2nd degree, [2, 3] for 2nd+3rd
  "posted_on_linkedin": boolean,  // Recently posted on LinkedIn
  "changed_jobs": boolean,        // Recently changed jobs
  "mentioned_in_news": boolean    // Recently mentioned in news
}

NOTE: For location, industry, role, company, and similar ID-based fields,
you should describe what to search for in natural language. The user will
then use the parameter search API to resolve your suggestions to actual IDs.
Use the "name" field to describe what to look up.
`;

/**
 * @param {Object} client - Anthropic SDK client
 * @param {string} audienceDescription - Natural language description of target audience
 * @param {string} campaignGoal - What the user wants to achieve
 * @param {Object} logger
 * @returns {Promise<{success: boolean, searchParams?: Object, explanation?: string, error?: string}>}
 */
async function recommendSearch(client, audienceDescription, campaignGoal, logger) {
    const prompt = `You are a LinkedIn Sales Navigator expert. Your task is to recommend search parameters that will find the described target audience.

## TARGET AUDIENCE DESCRIPTION:
${audienceDescription}

## CAMPAIGN GOAL:
${campaignGoal}

## AVAILABLE SEARCH PARAMETERS:
${SN_SEARCH_SCHEMA}

## YOUR TASK:

Based on the target audience description and campaign goal, recommend Sales Navigator search parameters that will effectively find these people.

**Rules:**
- Only include parameters that are relevant to the audience description
- For ID-based fields (location, industry, role, company, etc.), put descriptive names in the "name" field — the user will resolve these to actual IDs later
- Use placeholder IDs like "LOOKUP_REQUIRED" for fields that need ID resolution
- Be specific but not overly restrictive — cast a reasonable net
- Include network_distance: [2, 3] unless the description suggests only close connections
- If the audience is likely to post on LinkedIn, set posted_on_linkedin: true

Respond in this exact format:

===SEARCH_PARAMS===
{JSON object with recommended parameters}

===EXPLANATION===
Brief explanation of why you chose these parameters and what to adjust if results are too broad or too narrow.`;

    try {
        const msg = await client.messages.create({
            model: "claude-sonnet-4-20250514",
            max_tokens: 2000,
            messages: [{ role: "user", content: prompt }]
        });

        const fullResponse = msg.content
            .filter(block => block.type === 'text')
            .map(block => block.text)
            .join('\n');

        const paramsMatch = fullResponse.match(/===SEARCH_PARAMS===\s*([\s\S]*?)(?====EXPLANATION===)/);
        const explanationMatch = fullResponse.match(/===EXPLANATION===\s*([\s\S]*?)$/);

        let searchParams = null;
        if (paramsMatch) {
            try {
                // Extract JSON from the matched content (handles markdown code blocks)
                const jsonStr = paramsMatch[1].replace(/```json?\s*/g, '').replace(/```/g, '').trim();
                searchParams = JSON.parse(jsonStr);
            } catch (parseError) {
                logger.warn('Failed to parse search params JSON', { raw: paramsMatch[1], error: parseError.message });
                return { success: false, error: `Failed to parse LLM response as JSON: ${parseError.message}` };
            }
        }

        const explanation = explanationMatch ? explanationMatch[1].trim() : '';

        logger.info('Search recommendation generated', {
            inputTokens: msg.usage?.input_tokens,
            outputTokens: msg.usage?.output_tokens,
            paramKeys: searchParams ? Object.keys(searchParams) : []
        });

        return { success: true, searchParams, explanation };
    } catch (error) {
        logger.error('Search recommendation failed', { error: error.message, status: error.status });
        return { success: false, error: error.message };
    }
}

module.exports = { recommendSearch, SN_SEARCH_SCHEMA };
