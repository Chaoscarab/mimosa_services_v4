const config = require('@config');
const { handleApiError } = require('./fetch_utilities/handleApiError');

const getOwnProfile = async (account_id, logger) => {
    const maxRetries = 3;
    const delay = 3000;

    if (!logger) {
        throw new Error('Logger is required for getOwnProfile');
    }

    if (!account_id) {
        logger.error('account_id is required for getOwnProfile', { account_id });
        return { response: null, error: 'account_id is required' };
    }

    const isProduction = process.env.NODE_ENV === 'production';
    const isTestAccount = account_id.startsWith('test-provider-');

    let baseUrl = '';
    if (isTestAccount) {
        baseUrl = config.dev.testUrl.Unipile || `http://localhost:${config.unipile.port}`;
        logger.info('Test account detected, routing to mock server', { account_id, baseUrl });
    } else if (config.production) {
        baseUrl = `https://${config.unipile.dns}`;
    } else {
        baseUrl = config.dev.testUrl.Unipile || `http://localhost:${config.unipile.port}`;
    }

    const endpoint = `/api/v1/users/me?account_id=${encodeURIComponent(account_id)}`;
    const url = `${baseUrl}${endpoint}`;

    logger.info('getOwnProfile URL configuration', {
        nodeEnv: process.env.NODE_ENV,
        isProduction,
        configProduction: config.production,
        unipiledns: config.unipile.dns,
        baseUrl,
        url,
        hasApiKey: !!config.unipile.apiKey
    });

    const options = {
        method: 'GET',
        headers: {
            accept: 'application/json',
            'X-API-KEY': config.unipile.apiKey
        }
    };

    try {
        for (let attempt = 0; attempt <= maxRetries; attempt++) {
            try {
                const response = await fetch(url, options);
                const body = await response.json();

                if (response.ok) {
                    return { response: body, error: null };
                }

                const errorInfo = handleApiError(response, body);
                logger.warn(`Attempt ${attempt + 1} failed: ${errorInfo.message}`);

                if (!errorInfo.isRetryable || attempt === maxRetries) {
                    return { error: errorInfo, response: body };
                }

                await new Promise(res => setTimeout(res, (delay + (Math.random() * 1000)) * Math.pow(2, attempt)));
            } catch (error) {
                logger.error(`Attempt ${attempt + 1} failed:`, {
                    error: error.message,
                    stack: error.stack
                });

                if (attempt === maxRetries) {
                    return { response: null, error: 'timed out' };
                }

                await new Promise(res => setTimeout(res, delay * Math.pow(2, attempt)));
            }
        }
    } catch (error) {
        logger.error('Error retrieving own profile', {
            error: error.message,
            stack: error.stack,
            account_id
        });
        return { response: null, error: 'Own profile retrieval failed' };
    }

    return { response: null, error: 'Unknown error occurred' };
};

module.exports = { getOwnProfile };