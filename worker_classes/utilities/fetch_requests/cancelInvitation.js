const config = require('@config');
const { handleApiError } = require('./fetch_utilities/handleApiError');

/**
 * Cancel a pending LinkedIn invitation
 * DELETE /api/v1/users/invite/sent/{invitation_id}?account_id={account_id}
 *
 * @param {Object} params
 * @param {string} params.invitation_id - The id of the invitation to cancel
 * @param {string} params.account_id - The id of the account to perform the request from
 * @param {Object} params.logger - Logger instance
 * @returns {Promise<{response: Object|null, error: Object|null, retryCount: number}>}
 */
const cancelInvitation = async ({ invitation_id, account_id, logger }) => {
    const maxRetries = 3;
    const delay = 3000;

    if (!logger) {
        throw new Error('Logger is required for cancelInvitation');
    }

    if (!invitation_id) {
        logger.error('invitation_id is required for cancelInvitation');
        return { response: null, error: { message: 'invitation_id is required', isRetryable: false }, retryCount: 0 };
    }

    if (!account_id) {
        logger.error('account_id is required for cancelInvitation');
        return { response: null, error: { message: 'account_id is required', isRetryable: false }, retryCount: 0 };
    }

    let baseUrl = config.devUnipileTest;

    if (config.production) {
        baseUrl = `https://${config.unipile.dns}`;
    }

    const endpoint = `/api/v1/users/invite/sent/${encodeURIComponent(invitation_id)}`;
    const url = `${baseUrl}${endpoint}?account_id=${encodeURIComponent(account_id)}`;

    logger.info('Canceling LinkedIn invitation', {
        url,
        invitation_id,
        account_id
    });

    try {
        for (let attempt = 0; attempt <= maxRetries; attempt++) {
            try {
                if (attempt > 0) {
                    logger.info(`RETRY_ATTEMPT: Cancel invitation retry ${attempt} for invitation ${invitation_id}`);
                }

                const response = await fetch(url, {
                    method: 'DELETE',
                    headers: {
                        'accept': 'application/json',
                        'X-API-KEY': config.unipile.apiKey
                    }
                });

                const body = await response.json();

                logger.info('Cancel invitation API response received', {
                    status: response.status,
                    body,
                    attempt: attempt + 1
                });

                if (response.ok) {
                    if (attempt > 0) {
                        logger.info(`RETRY_SUCCESS: Cancel invitation succeeded after ${attempt} retries for ${invitation_id}`);
                    }
                    return { response: body, error: null, retryCount: attempt };
                }

                // 400 - invalid invitation id
                if (response.status === 400) {
                    logger.warn('Invalid invitation ID for cancellation', {
                        invitation_id,
                        status: response.status,
                        body
                    });
                    return { response: body, error: { message: 'Invalid invitation ID', status: 400, isRetryable: false }, retryCount: 0 };
                }

                // 404 - invitation not found (may already be accepted/withdrawn)
                if (response.status === 404) {
                    logger.warn('Invitation not found for cancellation (may already be accepted or withdrawn)', {
                        invitation_id,
                        status: response.status
                    });
                    return { response: body, error: { message: 'Invitation not found', status: 404, isRetryable: false }, retryCount: 0 };
                }

                const errorInfo = handleApiError(response, body);
                logger.warn(`Attempt ${attempt + 1} failed: ${errorInfo.message}`, {
                    status: response.status,
                    errorType: errorInfo.type,
                    errorMessage: errorInfo.message,
                    isRetryable: errorInfo.isRetryable,
                    invitation_id,
                    attempt: attempt + 1
                });

                if (!errorInfo.isRetryable || attempt === maxRetries) {
                    if (attempt > 0) {
                        logger.warn(`RETRY_FAILED: Cancel invitation failed after ${attempt} retries for ${invitation_id}`);
                    }
                    return { error: errorInfo, response: body, retryCount: attempt };
                }

                await new Promise(res => setTimeout(res, (delay + (Math.random() * 1000)) * Math.pow(2, attempt)));
            } catch (error) {
                logger.error(`Cancel invitation attempt ${attempt + 1} failed:`, {
                    error: error.message,
                    stack: error.stack,
                    invitation_id
                });
                if (attempt === maxRetries) {
                    return { response: null, error: { message: 'Request failed after retries', isRetryable: false }, retryCount: attempt };
                }
                await new Promise(res => setTimeout(res, delay * Math.pow(2, attempt)));
            }
        }
    } catch (error) {
        logger.error('Error canceling invitation', {
            error: error.message,
            stack: error.stack,
            invitation_id,
            account_id
        });
        return { response: null, error: { message: 'Cancel invitation failed', isRetryable: false }, retryCount: 0 };
    }

    return { response: null, error: { message: 'Unknown error occurred', isRetryable: false }, retryCount: 0 };
};

module.exports = { cancelInvitation };
