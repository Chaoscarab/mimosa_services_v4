const config = require('@config');
const { handleApiError } = require('./fetch_utilities/handleApiError');

/**
 * Retrieve a profile by provider/public identifier via Unipile.
 * Endpoint: GET /api/v1/users/{identifier}
 */
const getProfileByIdentifier = async (account_id, identifier, logger, options = {}) => {
    const maxRetries = 3;
    const delay = 3000;

    if (!logger) {
        throw new Error('Logger is required for getProfileByIdentifier');
    }

    if (!account_id) {
        logger.error('account_id is required for getProfileByIdentifier', { account_id });
        return { response: null, error: 'account_id is required' };
    }

    if (!identifier) {
        logger.error('identifier is required for getProfileByIdentifier', { identifier });
        return { response: null, error: 'identifier is required' };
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

    const queryParams = new URLSearchParams();
    queryParams.append('account_id', account_id);

    if (Array.isArray(options.linkedin_sections) && options.linkedin_sections.length > 0) {
        options.linkedin_sections.forEach(section => {
            if (section) {
                queryParams.append('linkedin_sections', section);
            }
        });
    }

    if (options.linkedin_api) {
        queryParams.append('linkedin_api', options.linkedin_api);
    }

    if (typeof options.notify === 'boolean') {
        queryParams.append('notify', String(options.notify));
    }

    const endpoint = `/api/v1/users/${encodeURIComponent(identifier)}?${queryParams.toString()}`;
    const url = `${baseUrl}${endpoint}`;

    logger.info('getProfileByIdentifier URL configuration', {
        nodeEnv: process.env.NODE_ENV,
        isProduction,
        configProduction: config.production,
        unipiledns: config.unipile.dns,
        baseUrl,
        url,
        identifier,
        hasApiKey: !!config.unipile.apiKey
    });

    const requestOptions = {
        method: 'GET',
        headers: {
            accept: 'application/json',
            'X-API-KEY': config.unipile.apiKey
        }
    };

    try {
        for (let attempt = 0; attempt <= maxRetries; attempt++) {
            try {
                const response = await fetch(url, requestOptions);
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
        logger.error('Error retrieving profile by identifier', {
            error: error.message,
            stack: error.stack,
            account_id,
            identifier
        });
        return { response: null, error: 'Profile retrieval failed' };
    }

    return { response: null, error: 'Unknown error occurred' };
};

module.exports = { getProfileByIdentifier };