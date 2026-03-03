const config = require('@config');
const { handleApiError } = require('./fetch_utilities/handleApiError');
//items is an array of {url: string, fileName: string}[]

/**
 * Transform search parameters from frontend format to API format
 * Frontend sends {id, label} objects, API expects just ID strings
 */
function transformSearchParams(params) {
    if (!params) return params;
    
    const transformed = { ...params };
    
    // Fields that use paramObj format (objects with id and label)
    const fieldsWithParamObj = [
        'location', 'industry', 'school', 'company', 
        'company_location', 'past_company', 'function', 
        'role', 'past_role', 'connection_of', 'persona',
        'account_lists', 'lead_lists', 'groups'
    ];
    
    fieldsWithParamObj.forEach(field => {
        if (transformed[field]) {
            // Handle include/exclude structure
            if (transformed[field].include && Array.isArray(transformed[field].include)) {
                transformed[field].include = transformed[field].include.map(item => 
                    typeof item === 'object' && item.id ? item.id : item
                );
            }
            if (transformed[field].exclude && Array.isArray(transformed[field].exclude)) {
                transformed[field].exclude = transformed[field].exclude.map(item => 
                    typeof item === 'object' && item.id ? item.id : item
                );
            }
        }
    });
    
    // Handle groups (direct array, not include/exclude)
    if (transformed.groups && Array.isArray(transformed.groups)) {
        transformed.groups = transformed.groups.map(item => 
            typeof item === 'object' && item.id ? item.id : item
        );
    }
    
    // Convert network_distance from strings to numbers (API expects numbers, not strings)
    // Valid values: 1, 2, 3 (numbers) or "GROUP" (string)
    if (transformed.network_distance && Array.isArray(transformed.network_distance)) {
        transformed.network_distance = transformed.network_distance.map(item => {
            // Keep "GROUP" as string
            if (item === 'GROUP' || item === 'group') return 'GROUP';
            // Convert number strings to actual numbers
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
    const transformedForm = transformSearchParams(form);

    // Fields to exclude from API request (form metadata, not search params)
    // cursor is handled separately below
    const excludeFields = ['id', 'name', 'mediaAccountId', 'createdAt', 'updatedAt', 'isActive', 'formState', 'cursor'];
    
    // Filter out metadata fields, undefined values, and empty objects/arrays
    const cleanedParams = {};
    if (transformedForm) {
        Object.keys(transformedForm).forEach(key => {
            const value = transformedForm[key];
            // Skip excluded fields
            if (excludeFields.includes(key)) return;
            // Skip undefined/null
            if (value === undefined || value === null) return;
            // Skip empty strings
            if (value === '') return;
            // Skip empty arrays
            if (Array.isArray(value) && value.length === 0) return;
            // Skip false boolean values (API only wants true values or omit the field)
            if (typeof value === 'boolean' && value === false) return;
            
            // Handle objects with include/exclude structure
            if (typeof value === 'object' && !Array.isArray(value)) {
                const cleanedObj = {};
                
                // Only include non-empty include/exclude arrays
                if (Array.isArray(value.include) && value.include.length > 0) {
                    cleanedObj.include = value.include;
                }
                if (Array.isArray(value.exclude) && value.exclude.length > 0) {
                    cleanedObj.exclude = value.exclude;
                }
                
                // Only add the object if it has at least one valid field
                if (Object.keys(cleanedObj).length > 0) {
                    cleanedParams[key] = cleanedObj;
                }
                return;
            }
            
            cleanedParams[key] = value;
        });
    }

    // Prepare the request body
    // api: "sales_navigator" is required by Unipile API for Sales Navigator searches
    const requestBody = {
        api: 'sales_navigator',
        category: 'people',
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