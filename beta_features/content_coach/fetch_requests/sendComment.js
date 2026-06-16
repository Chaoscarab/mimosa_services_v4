/**
 * Send Comment - Unipile LinkedIn Comment API
 * 
 * Posts a comment on a LinkedIn post.
 * API: POST /api/v1/posts/{post_id}/comments
 * Docs: https://developer.unipile.com/reference/postscontroller_sendcomment
 */

const config = require('@config');
const { handleApiError } = require('../../../worker_classes/utilities/fetch_requests/fetch_utilities/handleApiError');

/**
 * Post a comment on a LinkedIn post via Unipile
 * 
 * @param {string} account_id - Unipile account ID
 * @param {string} post_id - LinkedIn post ID to comment on
 * @param {string} text - Comment text
 * @param {Object} logger
 * @returns {Promise<{response: Object|null, error: Object|null}>}
 */
const sendComment = async (account_id, post_id, text, logger) => {
    const maxRetries = 3;
    const delay = 3000;

    let baseUrl = config.dev.testUrl.Unipile;
    if (config.production) {
        baseUrl = `https://${config.unipile.dns}`;
    }

    const endpoint = `/api/v1/posts/${encodeURIComponent(post_id)}/comments`;
    const url = `${baseUrl}${endpoint}`;

    const requestBody = {
        account_id,
        text
    };

    logger.info('Sending LinkedIn comment via Unipile', {
        url,
        post_id,
        textLength: text.length
    });

    try {
        for (let attempt = 0; attempt <= maxRetries; attempt++) {
            if (attempt > 0) {
                logger.info(`RETRY_ATTEMPT: Comment post retry ${attempt} for post ${post_id}`);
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

            logger.info('Comment API response received', {
                status: response.status,
                body,
                attempt: attempt + 1
            });

            if (response.ok) {
                if (attempt > 0) {
                    logger.info(`RETRY_SUCCESS: Comment succeeded after ${attempt} retries`);
                }
                return { response: body, error: null };
            }

            const apiError = handleApiError(response, body);

            if (!apiError.isRetryable) {
                logger.warn('Comment non-retryable error', { apiError, post_id });
                return { response: null, error: apiError };
            }

            logger.warn('Comment retryable error', { apiError, attempt });
        }

        return { response: null, error: { message: 'Max retries exceeded for comment', isRetryable: false } };
    } catch (error) {
        logger.error('Comment request failed', { error: error.message, post_id });
        return { response: null, error: { message: error.message, isRetryable: false } };
    }
};

module.exports = { sendComment };
