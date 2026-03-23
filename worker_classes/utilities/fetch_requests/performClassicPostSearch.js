const config = require('@config');
const { handleApiError } = require('./fetch_utilities/handleApiError');

const performClassicPostSearch = async (account_id, logger, form, cursor) => {
    const maxRetries = 3;
    const delay = 3000;

    let baseUrl = config.dev.testUrl.Unipile;

    if (config.production) {
        baseUrl = `https://${config.unipile.dns}`;
    }

    const endpoint = `/api/v1/linkedin/search`;
    const url = `${baseUrl}${endpoint}?account_id=${account_id}`;

    // Fields to exclude from API request (form metadata, not search params)
    const excludeFields = ['id', 'name', 'mediaAccountId', 'createdAt', 'updatedAt', 'isActive', 'formState', 'cursor'];

    const cleanedParams = {};
    if (form) {
        Object.keys(form).forEach(key => {
            const value = form[key];
            if (excludeFields.includes(key)) return;
            if (value === undefined || value === null) return;
            if (value === '') return;
            if (Array.isArray(value) && value.length === 0) return;
            cleanedParams[key] = value;
        });
    }

    // Merge 'author' into 'posted_by' — the Unipile API uses posted_by.member/company
    // to filter by post author; it does not recognise a separate 'author' field.
    if (cleanedParams.author) {
        const author = cleanedParams.author;
        const postedBy = cleanedParams.posted_by || {};

        if (Array.isArray(author.member) && author.member.length > 0) {
            postedBy.member = [...new Set([...(postedBy.member || []), ...author.member])];
        }
        if (Array.isArray(author.company) && author.company.length > 0) {
            postedBy.company = [...new Set([...(postedBy.company || []), ...author.company])];
        }

        cleanedParams.posted_by = postedBy;
        delete cleanedParams.author;
    }

    const requestBody = {
        api: 'classic',
        category: 'posts',
        limit: config.APIs.find(api => api.label === 'LINKEDIN_CLASSIC_PEOPLE_SEARCH').results_limit,
        ...cleanedParams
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

    logger.info('Classic Post Search Request - Full Details', {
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
                    logger.info('Classic post search succeeded', {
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
        logger.error('Error retrieving post search results', error);
        return { response: null, error: 'Post search results retrieval failed' };
    }

    return { response: null, error: 'Unknown error occurred' };
};

module.exports = { performClassicPostSearch };
