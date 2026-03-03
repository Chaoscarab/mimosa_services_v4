const config = require('@config');
const { handleApiError } = require('./fetch_utilities/handleApiError');

const getRecievedInvites = async (account_id, cursor, logger) => {
    const maxRetries = 3;
    const delay = 3000;
    const limit = 50;
    if (!logger) {
        throw new Error('Logger is required for getRecievedInvites');
    }

    if (!account_id) {
        logger.error('account_id is required for getRecievedInvites', { account_id });
        return { response: null, error: 'account_id is required' };
    }

    // Check NODE_ENV directly to avoid config caching issues
    const isProduction = process.env.NODE_ENV === 'production';
    
    // Detect test accounts (start with "test-provider-")
    const isTestAccount = account_id.startsWith('test-provider-');
    
    // Use mock server for test accounts, otherwise use appropriate API
    let baseUrl = "";
    if (isTestAccount) {
        // Always route test accounts to mock server
        baseUrl = config.dev.testUrl.Unipile || `http://localhost:${config.unipile.port}`;
        logger.info('Test account detected, routing to mock server', { account_id, baseUrl });
    } else if (config.production) {
        baseUrl = `https://${config.unipile.dns}`;
    } else {
        baseUrl = config.dev.testUrl.Unipile || `http://localhost:${config.unipile.port}`;
    }
    let cursorParam = ''
    if(cursor){
        cursorParam = `cursor=${cursor}&`
    }
    
    const endpoint = `/api/v1/users/invite/received?${cursorParam}limit=${limit}&account_id=${account_id}`;
    const url = `${baseUrl}${endpoint}`;
    
    // Debug logging to see what URL is being used
    logger.info('getRecievedInvites URL configuration', {
        nodeEnv: process.env.NODE_ENV,
        isProduction,
        configProduction: config.production,
        unipiledns: config.unipile.dns,
        baseUrl,
        url,
        hasApiKey: !!config.unipile.apiKey
    });

    let options = {
          method: 'GET',
          headers: {
            accept: 'application/json',
            'X-API-KEY': config.unipile.apiKey
          },
        }

  // Handle file attachments
  try {
    // Retry logic for the POST request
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

        await new Promise(res => setTimeout(res, (delay + (Math.random() * 1000))  * Math.pow(2, attempt)));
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
    logger.error('Error retrieving Received Invites', {
      error: error.message,
      stack: error.stack,
      account_id: account_id
    });
    return { response: null, error: 'Search results retrieval failed' };
  }

  // This should never be reached due to the retry logic above
  return { response: null, error: 'Unknown error occurred' };
}


module.exports = { getRecievedInvites };
