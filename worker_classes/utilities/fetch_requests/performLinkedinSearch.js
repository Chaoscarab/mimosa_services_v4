const config = require('@config');
const { handleApiError } = require('./fetch_utilities/handleApiError');
//items is an array of {url: string, fileName: string}[]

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

    // Prepare the request body with limit, cursor, and form data
    // api: "classic" is required by Unipile API
    const requestBody = {
        api: 'classic',
        category: 'people',
        limit: config.APIs.find(api => api.label === 'LINKEDIN_CLASSIC_PEOPLE_SEARCH').results_limit,
        ...(form || {})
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