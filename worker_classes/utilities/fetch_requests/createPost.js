const config = require('@config');
const FormData = require('form-data');
const axios = require('axios');
const { handleApiError } = require('./fetch_utilities/handleApiError');
const { checkFileExists, getFileFromS3 } = require('../../../utilities/aws/s3_bucket/s3BucketCRUD');
const path = require('path');
const {testReport} = require('../../../utilities/reporting/testReport')

/**
 * Cleans Amazon product links by extracting the /dp/ASIN pattern.
 * Non-Amazon URLs are returned unchanged.
 */
function cleanExternalLink(url) {
    if (!url) return url;
    try {
        const parsed = new URL(url);
        if (parsed.hostname.match(/^(www\.)?amazon\./)) {
            const dpMatch = parsed.pathname.match(/\/dp\/([A-Z0-9]{10})/i);
            if (dpMatch) {
                return `${parsed.origin}/dp/${dpMatch[1]}`;
            }
        }
        return url;
    } catch {
        return url;
    }
}

async function createLNPost(postData, logger) {
    // postData should include: { text, account_id, attachments: [{s3Location, filename, mimeType}] }
    const maxRetries = 3;
    const delay = 3000;

    const productionUnipileUrl = config.unipile?.dns
        ? `https://${config.unipile.dns}`
        : `http://localhost:${config.unipile.port}`;

    // Use configured Unipile DNS in production; allow dev test URL override in non-production
    const baseUrl = config.production
        ? productionUnipileUrl
        : (config.dev.testUrl.Unipile || productionUnipileUrl);

    // Endpoint for creating posts (update this to the correct endpoint)
    const endpoint = "/api/v1/posts";
    
    let fullurl = baseUrl + endpoint;
    
    logger.info('Starting post creation', { 
        url: fullurl, 
        hasText: !!postData.text,
        textLength: postData.text?.length,
        textPreview: postData.text?.substring(0, 100),
        account_id: postData.account_id,
        attachmentCount: postData.attachments?.length || 0,
        hasExternalLink: !!postData.externalLink,
        externalLink: postData.externalLink || null,
        hasAsOrganization: !!postData.asOrganization,
        asOrganization: postData.asOrganization || null
    });

    const prepareAttachmentMeta = async () => {
        const preparedAttachments = [];

        if (!postData.attachments || postData.attachments.length === 0) {
            return preparedAttachments;
        }

        logger.info(`Attaching ${postData.attachments.length} files from S3`);

        for (const attachment of postData.attachments) {
            let s3Key = attachment.s3Location;

            if (s3Key.startsWith('http://') || s3Key.startsWith('https://')) {
                const bucketUrl = 'https://mimosa-messenger-bucket.s3.us-east-2.amazonaws.com/';
                if (s3Key.startsWith(bucketUrl)) {
                    s3Key = decodeURIComponent(s3Key.substring(bucketUrl.length));
                } else {
                    const lastSlashIndex = s3Key.lastIndexOf('/');
                    s3Key = decodeURIComponent(s3Key.substring(lastSlashIndex + 1));
                }
                logger.info(`Extracted S3 key from URL: ${s3Key}`);
            }

            const fileExists = await checkFileExists(s3Key);
            if (!fileExists) {
                logger.warn(`File not found in S3, skipping attachment: ${s3Key}`);
                continue;
            }

            preparedAttachments.push({
                s3Key,
                filename: attachment.filename || decodeURIComponent(path.basename(s3Key)),
                contentType: attachment.mimeType || 'application/octet-stream'
            });
        }

        return preparedAttachments;
    };

    const buildRequestForm = async (preparedAttachments) => {
        const form = new FormData();

        if (postData.text) {
            form.append('text', postData.text);
        }

        form.append('account_id', postData.account_id);

        if (postData.asOrganization) {
            form.append('as_organization', postData.asOrganization);
        }

        if (postData.externalLink) {
            const cleanedLink = cleanExternalLink(postData.externalLink);
            if (cleanedLink !== postData.externalLink) {
                logger.info('Cleaned external link', { original: postData.externalLink, cleaned: cleanedLink });
            }
            form.append('external_link', cleanedLink);
        }

        for (const attachment of preparedAttachments) {
            const fileStream = await getFileFromS3(attachment.s3Key);
            logger.info(`Streaming file from S3: ${attachment.filename} (${attachment.contentType})`);
            form.append('attachments', fileStream, {
                filename: attachment.filename,
                contentType: attachment.contentType
            });
        }

        // Log all form fields being sent (excluding file streams)
        const formFields = [];
        if (postData.text) formFields.push('text');
        formFields.push('account_id');
        if (postData.asOrganization) formFields.push('as_organization');
        if (postData.externalLink) formFields.push('external_link');
        if (preparedAttachments.length > 0) formFields.push(`attachments(${preparedAttachments.length})`);
        logger.info('FormData fields being sent', { fields: formFields, fieldCount: formFields.length });

        return form;
    };

    try {
        const preparedAttachments = await prepareAttachmentMeta();

        // Retry logic for the POST request
        for (let attempt = 0; attempt <= maxRetries; attempt++) {
            try {
                const form = await buildRequestForm(preparedAttachments);
                logger.info(`Making POST request to Unipile (attempt ${attempt + 1}/${maxRetries + 1})`, { url: fullurl });
                
                // Get FormData headers and add API key
                const headers = {
                    ...form.getHeaders(),
                    'X-API-KEY': config.unipile.apiKey
                };
                
                // Log FormData details for debugging
                logger.info('FormData headers and content', {
                    contentType: headers['content-type'],
                    boundary: headers['content-type']?.match(/boundary=(.+)$/)?.[1],
                    streamCount: form._streams?.length || 0
                });
                
                // Use axios which properly handles form-data streams
                const response = await axios.post(fullurl, form, {
                    headers: headers,
                    maxBodyLength: Infinity,
                    maxContentLength: Infinity,
                    timeout: 60000 // 60 second timeout
                });

                logger.info(`Received response from Unipile`, { status: response.status });
                const body = response.data;
                
                // Axios considers 2xx as success
                if (response.status >= 200 && response.status < 300) {
                    // Success! Return response (cleanup handled by caller)
                    return { response: body, error: null };
                }

                // This code only runs if response is not 2xx (success case returns above)
                logger.error(`Unipile API error response`, { 
                    status: response.status, 
                    body: body,
                    account_id: postData.account_id,
                    hasText: !!postData.text,
                    textLength: postData.text?.length
                });
                
                const errorInfo = handleApiError(response, body);
                logger.warn(`Attempt ${attempt + 1} failed: ${errorInfo.message}`);

                if (!errorInfo.isRetryable || attempt === maxRetries) {
                    return { error: errorInfo, response: body };
                }

                await new Promise(res => setTimeout(res, (delay + (Math.random() * 1000)) * Math.pow(2, attempt)));
            } catch (error) {
                // Handle axios errors
                if (error.response) {
                    // Server responded with error status
                    logger.error(`Attempt ${attempt + 1} failed with status ${error.response.status}:`, error.response.data);
                    const errorInfo = handleApiError(error.response, error.response.data);
                    
                    if (!errorInfo.isRetryable || attempt === maxRetries) {
                        return { error: errorInfo, response: error.response.data };
                    }
                } else if (error.request) {
                    // Request made but no response
                    logger.error(`Attempt ${attempt + 1} failed - no response:`, error.message);
                    if (attempt === maxRetries) {
                        return { response: null, error: error.message || 'No response from Unipile API' };
                    }
                } else {
                    // Error setting up request
                    logger.error(`Attempt ${attempt + 1} failed:`, error.message);
                    if (attempt === maxRetries) {
                        return { response: null, error: error.message };
                    }
                }
                
                await new Promise(res => setTimeout(res, delay * Math.pow(2, attempt)));
            }
        }
    } catch (error) {
        logger.error('Error creating post:', error);
        return { response: null, error: error.message || 'Post creation failed' };
    }

    // This should never be reached due to the retry logic above
    return { response: null, error: 'Unknown error occurred' };
}

module.exports = { createLNPost };