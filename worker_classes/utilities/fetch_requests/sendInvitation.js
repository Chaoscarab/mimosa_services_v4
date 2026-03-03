const config = require('@config');
const FormData = require('form-data');
const { handleApiError } = require('./fetch_utilities/handleApiError');
//items is an array of {url: string, fileName: string}[]

const sendInvitation = async ({ provider_id, account_id, user_email = null, message, logger }) => {

    const maxRetries = 3;
    const delay = 3000;
    
    let baseUrl = config.devUnipileTest;
  
    if (config.production) {
        baseUrl = `https://${config.unipile.dns}`;
    }

    const endpoint = "/api/v1/users/invite";
    const url = `${baseUrl}${endpoint}`;
    
    // Prepare request body matching Unipile API specification
    const requestBody = {
        provider_id: provider_id,  // Required: The LinkedIn profile ID
        account_id: account_id,     // Required: The account sending invitation
        message: message            // Optional: Max 300 chars
    };
    
    // Add optional email (LinkedIn specific requirement)
    if (user_email) {
        requestBody.user_email = user_email;
    }
    logger.info('Sending LinkedIn invitation', {
        url,
        requestBody: {
            provider_id: requestBody.provider_id,
            account_id: requestBody.account_id,
            has_message: !!message,
            has_email: !!user_email
        }
    });

  // Send invitation
  try {
    // Retry logic for the POST request
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        if (attempt > 0) {
          logger.info(`RETRY_ATTEMPT: LinkedIn invitation retry ${attempt} for profile ${provider_id}`);
        }
        
        const response = await fetch(url, {
          method: 'POST',
          headers: {
            'accept': 'application/json',
            'content-type': 'application/json',
            'X-API-KEY': config.unipile.apiKey
          },
          body: JSON.stringify(requestBody)
        });

        const body = await response.json();

        logger.info('Invitation API response received', {
          url,
          status: response.status,
          statusText: response.statusOk,
          headers: {
            'content-type': response.headers.get('content-type'),
            'content-length': response.headers.get('content-length')
          },
          body,
          bodyKeys: body ? Object.keys(body) : null,
          attempt: attempt + 1
        });

        if (response.ok) {
          if (attempt > 0) {
            logger.info(`RETRY_SUCCESS: LinkedIn invitation succeeded after ${attempt} retries for profile ${provider_id}`);
          }
          logger.info('Invitation success - returning response', {
            invitationId: body?.invitation_id || body?.id,
            responseObject: body
          });
          return { response: body, error: null, retryCount: attempt };
        }

        //"This invitation requires the user's email address." status:400 type "emailMissing" shares invalid parameters

        if(response.status === 400 && body.type === "emailMissing"){
            logger.warn('Invitation failed due to missing email address.', {
              status: response.status,
              type: body.type,
              provider_id
            });
            console.log('Invitation failed due to missing email address.');
            return { response: null, error: 'emailMissing', retryCount: 0 };
        }

        // "Should delay new invitation to this recipient" - already invited recently
        if(response.status === 422 && body.type === "errors/already_invited_recently"){
            logger.warn('Invitation already sent recently to this user', {
                provider_id,
                status: response.status,
                type: body.type,
                detail: body.detail
            });
            return { response: { provider_id }, error: 'alreadyInvited', retryCount: 0 };
        }

        // Rate limit error - temporary provider limit reached
        if(response.status === 422 && body.type === "errors/cannot_resend_yet"){
            logger.warn('Rate limit reached - temporary provider limit', {
                provider_id,
                status: response.status,
                type: body.type,
                detail: body.detail
            });
            return { 
                response: null, 
                error: {
                    message: 'Rate limit - temporary provider limit reached',
                    type: 'errors/cannot_resend_yet',
                    status: 422,
                    isRetryable: false,
                    shouldPause: true
                }, 
                retryCount: 0 
            };
        }

        const errorInfo = handleApiError(response, body);
        logger.warn(`Attempt ${attempt + 1} failed: ${errorInfo.message}`, {
          status: response.status,
          statusText: response.statusText,
          errorType: errorInfo.type,
          errorMessage: errorInfo.message,
          isRetryable: errorInfo.isRetryable,
          body,
          provider_id,
          attempt: attempt + 1
        });

        if (!errorInfo.isRetryable || attempt === maxRetries) {
          if (attempt > 0) {
            logger.warn(`RETRY_FAILED: LinkedIn invitation failed after ${attempt} retries for profile ${provider_id}`);
          }
          return { error: errorInfo, response: body, retryCount: attempt };
        }

        await new Promise(res => setTimeout(res, (delay + (Math.random() * 1000))  * Math.pow(2, attempt)));
      } catch (error) {
        logger.error(`Attempt ${attempt + 1} failed with exception:`, {
          message: error.message,
          stack: error.stack,
          provider_id,
          url,
          attempt: attempt + 1
        });
        if (attempt === maxRetries) {
          if (attempt > 0) {
            logger.warn(`RETRY_FAILED: LinkedIn invitation timed out after ${attempt} retries for profile ${provider_id}`);
          }
          return { response: null, error: 'timed out', retryCount: attempt };
        }
        await new Promise(res => setTimeout(res, delay * Math.pow(2, attempt)));
      }
    }
  } catch (error) {
    logger.error('Error sending invitation', error);
    return { response: null, error: 'Invitation sending failed', retryCount: 0 };
  }

  // This should never be reached due to the retry logic above
  return { response: null, error: 'Unknown error occurred' };
}

module.exports = { sendInvitation };