/**
 * Post Search Suggester — AI-powered post search parameter recommendation
 *
 * Phase 1: Takes a user's intent description, generates recommended
 *          post search parameters including keyword suggestions and
 *          natural-language names for entity-based fields (people/companies).
 *
 * Phase 2: Receives entity search results (people/companies found via API),
 *          selects the best matches, and returns final form-ready parameters.
 */

const POST_SEARCH_SCHEMA = `
LinkedIn Classic Post Search Parameters (all optional):
{
  "name": "string",               // A descriptive name for this saved search
  "keywords": "string",           // Free text search keywords (most important filter)
  "sort_by": "relevance" | "date",
  "date_posted": "past_day" | "past_week" | "past_month",
  "content_type": "videos" | "images" | "live_videos" | "collaborative_articles" | "documents",
  "posted_by": {
    "me": boolean,                // Posts by the user's own account
    "first_connections": boolean, // Posts by 1st degree connections
    "people_you_follow": boolean, // Posts by people the user follows
    "member": [string],           // Specific people (NEEDS ENTITY LOOKUP — provide search terms)
    "company": [string]           // Specific companies (NEEDS ENTITY LOOKUP — provide search terms)
  },
  "mentioning": {
    "member": [string],           // People mentioned in posts (NEEDS ENTITY LOOKUP)
    "company": [string]           // Companies mentioned in posts (NEEDS ENTITY LOOKUP)
  },
  "author": {
    "member": [string],           // Specific author people (NEEDS ENTITY LOOKUP)
    "company": [string]           // Specific author companies (NEEDS ENTITY LOOKUP)
  }
}

IMPORTANT NOTES:
- "keywords" is the most powerful filter. Use specific, targeted terms.
- For member/company arrays, provide descriptive SEARCH TERMS that will be used
  to look up actual LinkedIn entity IDs. For example: "HubSpot", "Salesforce",
  "marketing thought leaders", etc.
- Boolean filters in posted_by (me, first_connections, people_you_follow) are
  simple true/false — no lookup needed.
- Only include parameters that are directly relevant. Don't fill in everything.
`;

/**
 * Phase 1: Generate initial recommendations with entity search terms
 *
 * @param {Object} client - Anthropic SDK client
 * @param {string} intentDescription - User's description of what posts they want
 * @param {Object} logger
 * @returns {Promise<{success: boolean, suggestions?: Object, entitySearches?: Array, analysis?: string, error?: string}>}
 */
async function suggestPostSearchParams(client, intentDescription, logger) {
    const prompt = `You are a LinkedIn content search expert. A user wants to find specific types of LinkedIn posts for engagement. Based on their description, recommend the best search parameters.

## USER'S DESCRIPTION OF TARGET POSTS:
${intentDescription}

## AVAILABLE SEARCH PARAMETERS:
${POST_SEARCH_SCHEMA}

## YOUR TASK:

Analyze the user's description and recommend post search parameters that will find the posts they're looking for.

**Rules:**
- Focus on "keywords" as the primary filter. Pick specific, high-signal terms.
- Only include parameters that directly serve the user's intent. Leave out everything else.
- For entity fields (member/company in posted_by, mentioning, author), provide specific search terms that should be looked up via LinkedIn search API. Be precise with names.
- Give the search a clear, descriptive name.
- Think about what "date_posted" makes sense. For trending topics use "past_week". For evergreen content, leave it out.
- Think about "content_type" only if the user specifically mentions wanting videos, images, etc.

Respond in this exact format:

===SEARCH_PARAMS===
{JSON object with recommended parameters — use search terms for entity fields, not IDs}

===ENTITY_SEARCHES===
{JSON array of entity lookups needed, each object has: "field" (e.g. "posted_by.member"), "searchType" ("people" or "company"), "searchTerms" (array of strings to search for). Empty array [] if no entity lookups needed.}

===ANALYSIS===
Explain your reasoning: why you chose these parameters, what kinds of posts they will surface, and what the user might want to adjust if results are too broad or too narrow. Be specific.`;

    try {
        const msg = await client.messages.create({
            model: 'claude-sonnet-4-20250514',
            max_tokens: 2000,
            messages: [{ role: 'user', content: prompt }]
        });

        const fullResponse = msg.content
            .filter(block => block.type === 'text')
            .map(block => block.text)
            .join('\n');

        const paramsMatch = fullResponse.match(/===SEARCH_PARAMS===\s*([\s\S]*?)(?====ENTITY_SEARCHES===)/);
        const entityMatch = fullResponse.match(/===ENTITY_SEARCHES===\s*([\s\S]*?)(?====ANALYSIS===)/);
        const analysisMatch = fullResponse.match(/===ANALYSIS===\s*([\s\S]*?)$/);

        let suggestions = null;
        let entitySearches = [];

        if (paramsMatch) {
            try {
                const jsonStr = paramsMatch[1].replace(/```json?\s*/g, '').replace(/```/g, '').trim();
                suggestions = JSON.parse(jsonStr);
            } catch (parseError) {
                logger.warn('Failed to parse search params JSON', { raw: paramsMatch[1], error: parseError.message });
                return { success: false, error: `Failed to parse search parameters: ${parseError.message}` };
            }
        }

        if (entityMatch) {
            try {
                const jsonStr = entityMatch[1].replace(/```json?\s*/g, '').replace(/```/g, '').trim();
                entitySearches = JSON.parse(jsonStr);
            } catch (parseError) {
                logger.warn('Failed to parse entity searches JSON, continuing without', { error: parseError.message });
                entitySearches = [];
            }
        }

        const analysis = analysisMatch ? analysisMatch[1].trim() : '';

        logger.info('Post search suggestions generated (phase 1)', {
            inputTokens: msg.usage?.input_tokens,
            outputTokens: msg.usage?.output_tokens,
            paramKeys: suggestions ? Object.keys(suggestions) : [],
            entitySearchCount: entitySearches.length
        });

        return { success: true, suggestions, entitySearches, analysis };
    } catch (error) {
        logger.error('Post search suggestion failed', { error: error.message });
        return { success: false, error: error.message };
    }
}

/**
 * Phase 2: Given entity search results, select the best matches and
 * return final form-ready parameters.
 *
 * @param {Object} client - Anthropic SDK client
 * @param {string} intentDescription - Original user intent
 * @param {Object} phase1Suggestions - The suggestions from phase 1
 * @param {Array} entityResults - Array of { field, searchType, searchTerm, results: [{id, label/name, headline?}] }
 * @param {Object} logger
 * @returns {Promise<{success: boolean, finalParams?: Object, analysis?: string, error?: string}>}
 */
async function selectEntities(client, intentDescription, phase1Suggestions, entityResults, logger) {
    const entityResultsFormatted = entityResults.map(er => {
        const results = er.results.map((r, i) => `  ${i + 1}. ID: "${r.id}" | Name: "${r.label || r.name}" ${r.headline ? `| ${r.headline}` : ''}`).join('\n');
        return `Field: ${er.field} (searched for: "${er.searchTerm}")\nType: ${er.searchType}\nResults:\n${results || '  (no results found)'}`;
    }).join('\n\n');

    const prompt = `You are selecting the best LinkedIn entity matches for a post search configuration.

## ORIGINAL USER INTENT:
${intentDescription}

## RECOMMENDED SEARCH PARAMETERS (from phase 1):
${JSON.stringify(phase1Suggestions, null, 2)}

## ENTITY SEARCH RESULTS:
${entityResultsFormatted}

## YOUR TASK:

For each entity search result set, select the entities that best match the user's intent. Return the final search parameters with entity fields populated using the actual IDs and labels from the results.

**Rules:**
- Only select entities that clearly match the user's intent
- If no results match well for a field, leave that field empty
- Keep all non-entity parameters from phase 1 unchanged
- Return entities as arrays of objects with "id" and "label" keys

Respond in this exact format:

===FINAL_PARAMS===
{JSON object with the complete search parameters, entity fields as [{id, label}] arrays}

===SELECTION_REASONING===
Brief explanation of which entities you selected and why. Note any fields where no good match was found.`;

    try {
        const msg = await client.messages.create({
            model: 'claude-sonnet-4-20250514',
            max_tokens: 2000,
            messages: [{ role: 'user', content: prompt }]
        });

        const fullResponse = msg.content
            .filter(block => block.type === 'text')
            .map(block => block.text)
            .join('\n');

        const paramsMatch = fullResponse.match(/===FINAL_PARAMS===\s*([\s\S]*?)(?====SELECTION_REASONING===)/);
        const reasoningMatch = fullResponse.match(/===SELECTION_REASONING===\s*([\s\S]*?)$/);

        let finalParams = null;
        if (paramsMatch) {
            try {
                const jsonStr = paramsMatch[1].replace(/```json?\s*/g, '').replace(/```/g, '').trim();
                finalParams = JSON.parse(jsonStr);
            } catch (parseError) {
                logger.warn('Failed to parse final params', { error: parseError.message });
                return { success: false, error: `Failed to parse entity selection: ${parseError.message}` };
            }
        }

        const selectionReasoning = reasoningMatch ? reasoningMatch[1].trim() : '';

        logger.info('Entity selection complete (phase 2)', {
            inputTokens: msg.usage?.input_tokens,
            outputTokens: msg.usage?.output_tokens
        });

        return { success: true, finalParams, analysis: selectionReasoning };
    } catch (error) {
        logger.error('Entity selection failed', { error: error.message });
        return { success: false, error: error.message };
    }
}

module.exports = { suggestPostSearchParams, selectEntities };
