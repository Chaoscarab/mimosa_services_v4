/**
 * Add Reaction - Unipile LinkedIn Post Reaction API
 * 
 * Adds a reaction (like, celebrate, etc.) to a LinkedIn post.
 * API: POST /api/v1/posts/{post_id}/reactions
 * Docs: https://developer.unipile.com/reference/postscontroller_addpostreaction
 */

const config = require('@config');
const { handleApiError } = require('../../utilities/fetch_requests/fetch_utilities/handleApiError');

/**
 * Add a reaction to a LinkedIn post via Unipile
 * 
 * @param {string} account_id - Unipile account ID
 * @param {string} post_id - LinkedIn post ID
 * @param {string} reactionType - 'LIKE' | 'CELEBRATE' | 'SUPPORT' | 'LOVE' | 'INSIGHTFUL' | 'FUNNY'
 * @param {Object} logger
 * @returns {Promise<{response: Object|null, error: Object|null}>}
 */
const addReaction = async (account_id, post_id, reactionType, logger) => {
    const maxRetries = 3;
    const delay = 3000;

    let baseUrl = config.dev.testUrl.Unipile;
    if (config.production) {
        baseUrl = `https://${config.unipile.dns}`;
    }

    const endpoint = `/api/v1/posts/${encodeURIComponent(post_id)}/reactions`;
    const url = `${baseUrl}${endpoint}`;

    const requestBody = {
        account_id,
        reaction_type: reactionType
    };

    logger.info('Adding LinkedIn reaction via Unipile', {
        url,
        post_id,
        reactionType
    });

    try {
        for (let attempt = 0; attempt <= maxRetries; attempt++) {
            if (attempt > 0) {
                logger.info(`RETRY_ATTEMPT: Reaction retry ${attempt} for post ${post_id}`);
                await new Promise(resolve => setTimeout(resolve, delay * Math.pow(2, attempt - 1)));
            }

            const response = await fetch(url, {
                method: 'POST',
                headers: {
                    'accept': 'application/json',
                    'content-type': 'application/json',
                    'X-API-KEY': config.unipile.apiKey
                },
                body: JSON.stringify(requestBody),
                signal: AbortSignal.timeout(60000)
            });

            const body = await response.json();

            logger.info('Reaction API response received', {
                status: response.status,
                body,
                attempt: attempt + 1
            });

            if (response.ok) {
                return { response: body, error: null };
            }

            const apiError = handleApiError(response, body);

            if (!apiError.isRetryable) {
                logger.warn('Reaction non-retryable error', { apiError, post_id });
                return { response: null, error: apiError };
            }

            logger.warn('Reaction retryable error', { apiError, attempt });
        }

        return { response: null, error: { message: 'Max retries exceeded for reaction', isRetryable: false } };
    } catch (error) {
        logger.error('Reaction request failed', { error: error.message, post_id });
        return { response: null, error: { message: error.message, isRetryable: false } };
    }
};

module.exports = { addReaction };
