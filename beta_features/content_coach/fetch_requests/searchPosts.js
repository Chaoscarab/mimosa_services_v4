/**
 * Search Posts - Unipile LinkedIn Post Search
 * 
 * Searches for LinkedIn posts by a specific user or keyword.
 * Uses Unipile's LinkedIn search endpoint with category 'posts'.
 * 
 * API: GET /api/v1/linkedin/search or POST with body
 * Docs: https://developer.unipile.com/reference/linkedincontroller_search
 */

const config = require('@config');
const { handleApiError } = require('../../../worker_classes/utilities/fetch_requests/fetch_utilities/handleApiError');

/**
 * Search LinkedIn posts via Unipile
 * 
 * @param {string} account_id - Unipile account ID
 * @param {Object} logger
 * @param {Object} searchParams - { query, author_id, cursor }
 * @returns {Promise<{response: Object|null, error: Object|null}>}
 */
const searchPosts = async (account_id, logger, searchParams) => {
    const maxRetries = 3;
    const delay = 3000;

    let baseUrl = config.dev.testUrl.Unipile;
    if (config.production) {
        baseUrl = `https://${config.unipile.dns}`;
    }

    const endpoint = `/api/v1/linkedin/search`;
    const url = `${baseUrl}${endpoint}?account_id=${account_id}`;

    const body = {
        category: 'posts',
        api: 'classic'
    };

    if (searchParams.query) body.query = searchParams.query;
    if (searchParams.author_id) body.author_id = searchParams.author_id;
    if (searchParams.cursor) body.cursor = searchParams.cursor;

    logger.info('Searching LinkedIn posts via Unipile', {
        url,
        hasQuery: !!searchParams.query,
        hasAuthorId: !!searchParams.author_id,
        hasCursor: !!searchParams.cursor
    });

    try {
        for (let attempt = 0; attempt <= maxRetries; attempt++) {
            if (attempt > 0) {
                logger.info(`RETRY_ATTEMPT: Post search retry ${attempt}`);
                await new Promise(resolve => setTimeout(resolve, delay * Math.pow(2, attempt - 1)));
            }

            const response = await fetch(url, {
                method: 'POST',
                headers: {
                    'accept': 'application/json',
                    'content-type': 'application/json',
                    'X-API-KEY': config.unipile.apiKey
                },
                body: JSON.stringify(body),
                signal: AbortSignal.timeout(60000)
            });

            const responseBody = await response.json();

            logger.info('Post search API response received', {
                status: response.status,
                hasItems: !!responseBody?.items,
                itemCount: responseBody?.items?.length || 0,
                hasCursor: !!responseBody?.cursor,
                attempt: attempt + 1
            });

            if (response.ok) {
                return {
                    response: {
                        items: responseBody.items || [],
                        cursor: responseBody.cursor || null,
                        total: responseBody.items?.length || 0
                    },
                    error: null
                };
            }

            const apiError = handleApiError(response, responseBody);

            if (!apiError.isRetryable) {
                logger.warn('Post search non-retryable error', { apiError });
                return { response: null, error: apiError };
            }

            logger.warn('Post search retryable error', { apiError, attempt });
        }

        return { response: null, error: { message: 'Max retries exceeded for post search', isRetryable: false } };
    } catch (error) {
        logger.error('Post search request failed', { error: error.message });
        return { response: null, error: { message: error.message, isRetryable: false } };
    }
};

module.exports = { searchPosts };
