const config = require('@config');
const { handleApiError } = require('./fetch_utilities/handleApiError');

const performClassicCompanySearch = async (account_id, logger, form, cursor) => {
    const maxRetries = 3;
    const delay = 3000;

    let baseUrl = config.dev.testUrl.Unipile;

    if (config.production) {
        baseUrl = `https://${config.unipile.dns}`;
    }

    const endpoint = `/api/v1/linkedin/search`;
    const url = `${baseUrl}${endpoint}?account_id=${account_id}`;

    const requestBody = {
        api: 'classic',
        category: 'companies',
        limit: config.APIs.find(api => api.label === 'LINKEDIN_CLASSIC_PEOPLE_SEARCH').results_limit,
        ...(form || {})
    };

    if (cursor) {
        requestBody.cursor = cursor;
    }

    let options = {
        method: 'POST',
        headers: {
            accept: 'application/json',
            'content-type': 'application/json',
            'X-API-KEY': config.unipile.apiKey
        },
        body: JSON.stringify(requestBody)
    };

    logger.info('Classic Company Search Request - Full Details', {
        method: options.method,
        url: url,
        requestBodyKeys: Object.keys(requestBody),
        requestBody: requestBody,
        formInputKeys: form ? Object.keys(form) : 'no form provided'
    });

    try {
        for (let attempt = 0; attempt <= maxRetries; attempt++) {
            try {
                const response = await fetch(url, options);
                const body = await response.json();

                if (response.ok) {
                    logger.info('Classic company search succeeded', {
                        status: response.status,
                        itemsCount: body.items?.length || 0,
                        cursorReceived: !!body.cursor
                    });
                    return { response: body, error: null };
                }

                const errorInfo = handleApiError(response, body);
                logger.warn(`Attempt ${attempt + 1} failed: ${errorInfo.message}`, {
                    status: response.status,
                    errorType: errorInfo.type,
                    isRetryable: errorInfo.isRetryable
                });

                if (!errorInfo.isRetryable || attempt === maxRetries) {
                    return { error: errorInfo, response: body };
                }

                await new Promise(res => setTimeout(res, (delay + (Math.random() * 1000)) * Math.pow(2, attempt)));
            } catch (error) {
                logger.error(`Attempt ${attempt + 1} failed with network/parse error`, {
                    errorMessage: error.message,
                    attempt: attempt + 1,
                    maxRetries: maxRetries
                });
                if (attempt === maxRetries) {
                    return { response: null, error: 'timed out' };
                }
                await new Promise(res => setTimeout(res, delay * Math.pow(2, attempt)));
            }
        }
    } catch (error) {
        logger.error('Error retrieving company search results', error);
        return { response: null, error: 'Company search results retrieval failed' };
    }

    return { response: null, error: 'Unknown error occurred' };
};

module.exports = { performClassicCompanySearch };
