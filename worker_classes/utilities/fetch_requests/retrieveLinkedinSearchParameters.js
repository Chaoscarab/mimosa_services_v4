const config = require('@config');
const { handleApiError } = require('./fetch_utilities/handleApiError');
const { AppLogger } = require('../../../utilities/winston/winston');

// Initialize logger for this module - use main app logs directory
const logger = new AppLogger({...config.winston, logDir: `${config.winston.logDir}/app`});

const retrieveLinkedInSearchParameters = async (keywords = '', type, account_id, options = {}) => {
    // Add missing startTime declaration
    const startTime = Date.now();
    
    // Configuration with defaults from options
        const limit = Math.min(Math.max(options.limit || 10, 1), 100); // Clamp between 1-100
        const maxRetries = options.maxRetries || 3;
        const baseDelay = options.baseDelay || 3000;
    
    try{

          // Input validation
        if (!type) {
            throw new Error('Parameter "type" is required');
        }
        if (!account_id) {
            throw new Error('Parameter "accountId" is required');
        }

        // Valid LinkedIn search parameter types based on documentation
        const validTypes = ["LOCATION", "PEOPLE", "CONNECTIONS", "COMPANY", "SCHOOL", "INDUSTRY", "SERVICE", "JOB_FUNCTION", "JOB_TITLE",
            "EMPLOYMENT_TYPE", "SKILL", "GROUPS", "SALES_INDUSTRY", "DEPARTMENT", "PERSONA", "ACCOUNT_LISTS", "LEAD_LISTS",
            "TECHNOLOGIES", "SAVED_ACCOUNTS", "SAVED_SEARCHES", "RECENT_SEARCHES", 'RECENT_SEARCHES', "POSTAL_CODE", "DEPARTMENT",
            "HIRING_PROJECTS", "SAVED_FILTERS"
        ];
        
        if (!validTypes.includes(type)) {
            throw new Error(`Invalid type "${type}". Valid types: ${validTypes.join(', ')}`);
        }

        let baseUrl = config.dev.testUrl.Unipile;
        if(config.production){
        baseUrl = `https://${config.unipile.dns}`//`http://localhost:${config.unipile.port}`//; 
        }
        const endpoint = `/api/v1/linkedin/search/parameters`;
        const params = new URLSearchParams({
            type,
            account_id: account_id,
            limit: limit.toString(),
          });

        //KEYWORDS NOT APPLICABLE FOR EMPLOYMENT_TYPE
        if (keywords && type !== 'EMPLOYMENT_TYPE') {
            params.append('keywords', keywords);
        }
        const url = `${baseUrl}${endpoint}?${params.toString()}`;

        // Retry loop with exponential backoff
        for (let attempt = 0; attempt <= maxRetries; attempt++) {
            try {
                  logger.info('Starting LinkedIn search parameters request', {
                            type,
                            account_id,
                            keywords: keywords ? '***' : 'none', // Don't log sensitive keywords
                            limit,
                            attempt: 1,
                            maxRetries
                            });

                const response = await fetch(url, {
                    method: 'GET',
                    headers: {
                    'accept': 'application/json',
                    'X-API-KEY': config.unipile.apiKey,
                    },
                    timeout: 30000 // 30 second timeout
                });
        
              const body = await response.json();
        
              if (response.ok) {
                logger.info('LinkedIn search parameters request successful', {
                  type,
                  account_id,
                  resultCount: body.items?.length || 0,
                  attempt: attempt + 1
                });

                // Debug the full response structure
                logger.info('LinkedIn API Response Structure Debug', {
                  fullResponseBody: JSON.stringify(body, null, 2),
                  bodyType: typeof body,
                  hasItems: !!body.items,
                  itemsType: typeof body.items,
                  itemsLength: body.items?.length || 0,
                  firstItem: body.items?.[0] ? JSON.stringify(body.items[0], null, 2) : 'no_items',
                  responseKeys: Object.keys(body || {}),
                  itemsKeys: body.items?.[0] ? Object.keys(body.items[0]) : 'no_first_item'
                });
                
                return {
                  response: body, 
                  error: null,
                  metadata: {
                    attempt: attempt + 1,
                    duration: Date.now() - startTime
                  }
                };
              }
        
              const errorInfo = handleApiError(response, body);
              logger.warn(`LinkedIn API request failed on attempt ${attempt + 1}`, {
                attempt: attempt + 1,
                status: response.status,
                error: errorInfo.message,
                isRetryable: errorInfo.isRetryable,
                shouldReauth: errorInfo.shouldReauth
              });
        
              if (!errorInfo.isRetryable || attempt === maxRetries) {
                logger.error('LinkedIn search parameters request failed permanently', {
                  type,
                  account_id,
                  finalAttempt: attempt + 1,
                  error: errorInfo
                });
                
                return {
                  error: errorInfo, 
                  response: body,
                  metadata: {
                    attempt: attempt + 1,
                    duration: Date.now() - startTime
                  }
                };
              }
        
              const backoffDelay = baseDelay * Math.pow(2, attempt);
              logger.info(`Waiting ${backoffDelay}ms before retry`, { attempt: attempt + 1 });
              await new Promise(res => setTimeout(res, backoffDelay));
        
            } catch (error) {
              logger.error(`LinkedIn API request error on attempt ${attempt + 1}`, {
                attempt: attempt + 1,
                error: error.message,
                stack: error.stack
              });
              
              if (attempt === maxRetries) {
                return {
                  response: null, 
                  error: {
                    message: 'Request timeout or network error',
                    type: 'network_error',
                    isRetryable: false,
                    originalError: error.message
                  },
                  metadata: {
                    attempt: attempt + 1,
                    duration: Date.now() - startTime
                  }
                };
              } 
              
              const backoffDelay = baseDelay * Math.pow(2, attempt);
              await new Promise(res => setTimeout(res, backoffDelay));
            }
          }

    }catch(e){
        logger.error('Unexpected error in retrieveLinkedInSearchParameters', { 
            error: e.message, 
            stack: e.stack,
            parameters: { keywords, type, account_id },
            name: e.name,
            code: e.code
        });
        return {
            response: null,
            error: {
                message: 'Unexpected error occurred',
                type: 'unexpected_error',
                originalError: e.message,
                errorName: e.name,
                errorCode: e.code
            },
            metadata: {
                attempt: 1,
                duration: Date.now() - startTime
            }
        };
    }

}

module.exports = { retrieveLinkedInSearchParameters };