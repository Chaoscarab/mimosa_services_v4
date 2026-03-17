/**
 * Get Comment Replies - Unipile LinkedIn Comment Replies
 * 
 * Retrieves replies to a specific comment on a LinkedIn post.
 * Used by the monitoring system to check for engagement.
 * 
 * API: GET /api/v1/posts/{post_id}/comments
 * Docs: https://developer.unipile.com/docs/getting-started
 */

const config = require('@config');
const { handleApiError } = require('../../utilities/fetch_requests/fetch_utilities/handleApiError');

/*
 *
 * Get comments/replies on a LinkedIn post via Unipile
 * @param {string} account_id - Unipile account ID
 * @param {string} post_id - LinkedIn post ID to get comments from
 * @param {Object} logger
 * @param {string} [cursor] - Pagination cursor
 * @returns {Promise<{response: Object|null, error: Object|null}>}
 * 
 */
const getCommentReplies = async (account_id, post_id, logger, cursor) => {
    const maxRetries = 3;
    const delay = 3000;

    let baseUrl = config.dev.testUrl.Unipile;
    if (config.production) {
        baseUrl = `https://${config.unipile.dns}`;
    }

    const endpoint = `/api/v1/posts/${encodeURIComponent(post_id)}/comments`;
    let url = `${baseUrl}${endpoint}?account_id=${account_id}`;
    if (cursor) {
        url += `&cursor=${encodeURIComponent(cursor)}`;
    }

    logger.info('Fetching comment replies via Unipile', {
        url,
        post_id,
        hasCursor: !!cursor
    });

    try {
        for (let attempt = 0; attempt <= maxRetries; attempt++) {
            if (attempt > 0) {
                logger.info(`RETRY_ATTEMPT: Comment replies retry ${attempt} for post ${post_id}`);
                await new Promise(resolve => setTimeout(resolve, delay * Math.pow(2, attempt - 1)));
            }

            const response = await fetch(url, {
                method: 'GET',
                headers: {
                    'accept': 'application/json',
                    'X-API-KEY': config.unipile.apiKey
                },
                signal: AbortSignal.timeout(60000)
            });

            const body = await response.json();

            logger.info('Comment replies API response received', {
                status: response.status,
                hasItems: !!body?.items,
                itemCount: body?.items?.length || 0,
                hasCursor: !!body?.cursor,
                attempt: attempt + 1
            });

            if (response.ok) {
                return {
                    response: {
                        items: body.items || [],
                        cursor: body.cursor || null
                    },
                    error: null
                };
            }

            const apiError = handleApiError(response, body);

            if (!apiError.isRetryable) {
                logger.warn('Comment replies non-retryable error', { apiError, post_id });
                return { response: null, error: apiError };
            }

            logger.warn('Comment replies retryable error', { apiError, attempt });
        }

        return { response: null, error: { message: 'Max retries exceeded for comment replies', isRetryable: false } };
    } catch (error) {
        logger.error('Comment replies request failed', { error: error.message, post_id });
        return { response: null, error: { message: error.message, isRetryable: false } };
    }
};

module.exports = { getCommentReplies };
