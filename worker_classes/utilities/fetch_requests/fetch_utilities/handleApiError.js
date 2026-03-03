

function handleApiError(response, errorBody = {}) {
  const status = response.status;
  const type = errorBody?.type;

  const statusMessages = {
    400: 'Bad Request - Check your parameters.',
    401: 'Unauthorized - Your account may be disconnected.',
    403: 'Forbidden - You may lack permissions or need to re-authenticate.',
    404: 'Not Found - The requested resource does not exist.',
    500: 'Internal Server Error - Something went wrong on the server.',
    503: 'Service Unavailable - Try again later.',
    504: 'Gateway Timeout - The server took too long to respond.'
  };

  const typeMessages = {
    'errors/insufficient_permissions': 'You do not have permission to perform this action.',
    'errors/account_restricted': 'Your LinkedIn account has been restricted by the provider.',
    'errors/account_mismatch': 'This action cannot be performed with your current account.',
    'errors/unknown_authentication_context': 'Authentication context is unclear. Please reconnect via browser.',
    'errors/session_mismatch': 'Session mismatch - token does not match client session.',
    'errors/feature_not_subscribed': 'This feature is not subscribed or not authenticated properly.',
    'errors/resource_access_restricted': 'Access to this resource is restricted.',
    'errors/action_required': "Additional authentication is required. Complete it on the provider's app.",
    'errors/unexpected_error': 'An unexpected error occurred. Try again later.',
    'errors/provider_error': 'The provider is experiencing issues. Please try again later.',
    'errors/authentication_intent_error': 'Authentication intent failed. Restart the login process.',
    'errors/no_client_session': 'No client session is currently running.',
    'errors/no_channel': 'No communication channel to the client session.',
    'errors/no_handler': 'No handler found for this request.',
    'errors/network_down': 'Network is down on the server side. Please retry shortly.',
    'errors/service_unavailable': 'Service is temporarily unavailable.',
    'errors/request_timeout': 'Request timed out. Try again or contact support.'
  };

  const message = typeMessages[type] || statusMessages[status] || `Unexpected error (status ${status})`;

  return {
    status,
    type,
    message,
    isRetryable: [503, 504, 'errors/network_down', 'errors/service_unavailable', 'errors/request_timeout'].includes(type || status),
    shouldReauth: [401, 403, 'errors/account_restricted', 'errors/action_required', 'errors/unknown_authentication_context'].includes(type || status),
    shouldPause: ['errors/feature_not_subscribed'].includes(type)
  };
}

module.exports = { handleApiError } 
