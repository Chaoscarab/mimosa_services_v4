const config = require('@config');
const { handleApiError } = require('./fetch_utilities/handleApiError');

/**
 * Transform search parameters from frontend format to API format.
 * Frontend sends {id, label} objects; Unipile classic API expects just ID strings.
 */
function transformClassicSearchParams(params) {
    if (!params) return params;

    const transformed = { ...params };

    // Fields that arrive as {id, label}[] from the frontend
    const arrayObjFields = ['location', 'industry'];

    arrayObjFields.forEach(field => {
        if (Array.isArray(transformed[field])) {
            transformed[field] = transformed[field].map(item =>
                typeof item === 'object' && item.id ? item.id : item
            );
        }
    });

    return transformed;
}

const performClassicCompanySearch = async (account_id, logger, form, cursor) => {
    const maxRetries = 3;
    const delay = 3000;

    let baseUrl = config.dev.testUrl.Unipile;

    if (config.production) {
        baseUrl = `https://${config.unipile.dns}`;
    }

    const endpoint = `/api/v1/linkedin/search`;
    const url = `${baseUrl}${endpoint}?account_id=${account_id}`;

    // Transform form parameters from frontend format to API format
    const transformedForm = transformClassicSearchParams(form);

    // Fields to exclude from API request (form metadata, not search params)
    const excludeFields = ['id', 'name', 'mediaAccountId', 'createdAt', 'updatedAt', 'isActive', 'formState', 'cursor'];

    // Filter out metadata fields, undefined values, and empty objects/arrays
    const cleanedParams = {};
    if (transformedForm) {
        Object.keys(transformedForm).forEach(key => {
            const value = transformedForm[key];
            if (excludeFields.includes(key)) return;
            if (value === undefined || value === null) return;
            if (value === '') return;
            if (Array.isArray(value) && value.length === 0) return;
            if (typeof value === 'boolean' && value === false) return;
            cleanedParams[key] = value;
        });
    }

    const requestBody = {
        api: 'classic',
        category: 'companies',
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
