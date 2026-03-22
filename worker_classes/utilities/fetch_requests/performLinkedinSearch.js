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
    const arrayObjFields = [
        'location', 'industry', 'school', 'company',
        'past_company', 'connection_of', 'followers_of', 'service'
    ];

    arrayObjFields.forEach(field => {
        if (Array.isArray(transformed[field])) {
            transformed[field] = transformed[field].map(item =>
                typeof item === 'object' && item.id ? item.id : item
            );
        }
    });

    // Convert classic_network_distance values to numbers where applicable
    if (Array.isArray(transformed.classic_network_distance)) {
        transformed.classic_network_distance = transformed.classic_network_distance.map(item => {
            const num = Number(item);
            return isNaN(num) ? item : num;
        });
    }

    return transformed;
}

const performLinkedinSearch = async ( account_id, logger, form, cursor) => {
    const maxRetries = 3;
    const delay = 3000;


    let baseUrl = config.dev.testUrl.Unipile;

    if(config.production){
        baseUrl = `https://${config.unipile.dns}` // `http://localhost:${config.unipile.port}`;
    }

    const endpoint = `/api/v1/linkedin/search`;
    // account_id is passed as a query parameter, not in the body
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
            // For objects (like advanced_keywords), only include if non-empty
            if (typeof value === 'object' && !Array.isArray(value)) {
                const nonEmptyKeys = Object.keys(value).filter(k => value[k] !== undefined && value[k] !== null && value[k] !== '');
                if (nonEmptyKeys.length === 0) return;
                const cleanedObj = {};
                nonEmptyKeys.forEach(k => { cleanedObj[k] = value[k]; });
                cleanedParams[key] = cleanedObj;
                return;
            }
            cleanedParams[key] = value;
        });
    }

    // Prepare the request body with limit, cursor, and cleaned form data
    // api: "classic" is required by Unipile API
    const requestBody = {
        api: 'classic',
        category: 'people',
        limit: config.APIs.find(api => api.label === 'LINKEDIN_CLASSIC_PEOPLE_SEARCH').results_limit,
        ...cleanedParams
    };

    // Add cursor if present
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
        }

  // Detailed logging of the exact request being sent
  logger.info('LinkedIn Search Request - Full Details', {
      method: options.method,
      url: url,
      headers: {
        'accept': options.headers.accept,
        'content-type': options.headers['content-type'],
        'X-API-KEY': '***REDACTED***'
      },
      requestBodyKeys: Object.keys(requestBody),
      requestBody: requestBody,
      requestBodyString: options.body,
      formInputKeys: form ? Object.keys(form) : 'no form provided'
  });

  // Handle file attachments
  try {
    // Retry logic for the POST request
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const response = await fetch(url, options);

        const body = await response.json();

        if (response.ok) {
          logger.info('LinkedIn search succeeded', {
            status: response.status,
            statusText: response.statusText,
            itemsCount: body.items?.length || 0,
            hasConfigParams: !!body.config?.params,
            cursorReceived: !!body.cursor
          });
          return { response: body, error: null };
        }

        const errorInfo = handleApiError(response, body);
        logger.warn(`Attempt ${attempt + 1} failed: ${errorInfo.message}`, {
          status: response.status,
          statusText: response.statusText,
          errorType: errorInfo.type,
          isRetryable: errorInfo.isRetryable,
          shouldReauth: errorInfo.shouldReauth,
          responseBody: body
        });

        if (!errorInfo.isRetryable || attempt === maxRetries) {
          return { error: errorInfo, response: body };
        }

        await new Promise(res => setTimeout(res, (delay + (Math.random() * 1000))  * Math.pow(2, attempt)));
      } catch (error) {
        logger.error(`Attempt ${attempt + 1} failed with network/parse error`, {
          errorMessage: error.message,
          errorType: error.constructor.name,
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
    logger.error('Error retrieving search results', error);
    return { response: null, error: 'Search results retrieval failed' };
  }

  // This should never be reached due to the retry logic above
  return { response: null, error: 'Unknown error occurred' };
}

module.exports = { performLinkedinSearch };