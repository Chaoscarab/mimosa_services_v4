const config = require('@config');
const express = require('express');
const router = express.Router();
const { v4: uuidv4 } = require('uuid');
const {createRecord, readRecord, deleteManyRecords, updateRecord, rawQuery} = require('../utilities/database/postgres/queries/CorePgCRUD');
const busboy = require('busboy');
const { Upload } = require('@aws-sdk/lib-storage');
const {deleteMultipleFilesFromS3} = require('../utilities/aws/s3_bucket/s3BucketCRUD');
const {s3} = require('../utilities/aws/s3_bucket/s3Client');
const { getManager } = require('../socket/ioServer');

const { AppLogger } = require('../utilities/winston/winston');

// Production constants
const MAX_FILE_SIZE = 50 * 1024 * 1024; // 50MB
const MAX_FILES = 10;
const MAX_TEXT_LENGTH = 10000;
const ALLOWED_MIME_TYPES = [
    'image/jpeg', 'image/png', 'image/gif', 'image/webp',
    'video/mp4', 'video/mpeg', 'video/quicktime',
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
];

// Initialize the logger
const logger = new AppLogger({...config.winston, logDir: `${config.winston.logDir}/app/lnposts`});

// Request tracking middleware
function trackRequest(req, operation) {
    const requestId = require('crypto').randomUUID();
    req.requestId = requestId;
    
    logger.info(`[${requestId}] Starting ${operation}`, {
        requestId,
        operation,
        workspaceId: req.workspaceId,
        ip: req.ip,
        userAgent: req.get('User-Agent')
    });
    
    return requestId;
}

// Input validation helper
function validatePostData(data) {
    const errors = [];
    
    if (!data.mediaAccountId) errors.push('Media Account ID is required');
    if (!data.text) errors.push('Post text is required');
    if (data.provider && !['LINKEDIN', 'TWITTER', 'FACEBOOK'].includes(data.provider)) {
        errors.push('Invalid provider. Must be LINKEDIN, TWITTER, or FACEBOOK');
    }
    
    // Validate postDate format if provided
    if (data.postDate && !isValidISODate(data.postDate)) {
        errors.push('Invalid postDate format. Expected ISO 8601 format');
    }
    
    // Validate externalLink if provided
    if (data.externalLink && data.externalLink.length > 2048) {
        errors.push('External link exceeds maximum length of 2048 characters');
    }
    
    return errors;
}

function isValidISODate(dateString) {
    const date = new Date(dateString);
    return date instanceof Date && !isNaN(date.getTime());
}

function sanitizeInput(input) {
    if (typeof input === 'string') {
        return input.trim().substring(0, MAX_TEXT_LENGTH); // Limit length
    }
    return input;
}

// Common function to handle post creation/update
async function handlePostOperation(req, res, isUpdate = false) {
    let promiseArr = [];
    console.log('🎬 handlePostOperation started');
    console.log('📊 isUpdate:', isUpdate);
    const operation = isUpdate ? 'update' : 'create';
    logger.info(`POST /lnPost/${operation} called`);
    
    const workspaceId = req.workspaceId;
    console.log('🏢 WorkspaceId:', workspaceId);
    
    // Validate workspace ID is available
    if (!workspaceId) {
        console.log('❌ No workspaceId found!');
        return res.status(400).json({ 
            success: false, 
            error: 'Workspace ID is required but not found in request' 
        });
    }

    // Check content type and handle accordingly
    const contentType = req.get('Content-Type') || '';
    console.log('📄 Content-Type:', contentType);
    const isMultipart = contentType.includes('multipart/form-data');
    const isJSON = contentType.includes('application/json');
    console.log('🔍 isMultipart:', isMultipart, 'isJSON:', isJSON);

    let 
    postValues = {};
    let hasFormData = false;
    console.log(isJSON)

    // Handle JSON requests (for simple data without files)
    if (isJSON) {
        try {
            // Validate required fields
            const validationErrors = validatePostData(req.body);
            if (validationErrors.length > 0) {
                return res.status(400).json({
                    success: false,
                    error: 'Validation failed',
                    details: validationErrors
                });
            }

            // Sanitize and prepare data
            postValues = {
                text: sanitizeInput(req.body.text),
                mediaAccountId: sanitizeInput(req.body.mediaAccountId),
                provider: req.body.provider || 'LINKEDIN',
                postDate: req.body.postDate ? new Date(req.body.postDate).toISOString() : null,
                timezone: req.body.timezone || null,
                externalLink: req.body.externalLink || null,
                asOrganization: req.body.asOrganization || null
            };

            // For JSON requests, proceed directly to database operation
            if (isUpdate) {
                await performUpdateOperation(postValues, res, req.body.id);
            } else {
                await performCreateOperation(postValues, res);
            }

            let manager = getManager();
            if (manager) {
                const action = isUpdate ? 'update' : 'create';
                manager.sendFormUpdate(workspaceId, req.body.mediaAccountId, action, 'post', req.body.id || null);
                manager.emitWorkerEvent(workspaceId, req.body.mediaAccountId, 'post_updated', { action, postId: req.body.id || null });
            }
            return;
        } catch (error) {
            logger.error(`JSON processing error: ${error.message}`);
            return res.status(400).json({
                success: false,
                error: 'Invalid JSON data'
            });
        }
    }

    console.log(isMultipart)
    // Handle multipart form data (for file uploads)
    if (!isMultipart) {
        console.log('❌ Not multipart! Rejecting request');
        return res.status(400).json({
            success: false,
            error: 'Content-Type must be either application/json or multipart/form-data'
        });
    }

    console.log('✅ Starting busboy parsing...');
    
    // NOTE: Do NOT add workspaceId to postValues - it's not a column in scheduled_posts table
    // The workspace is accessed through the MediaAccount relationship
    
    const bb = busboy({ 
        headers: req.headers,
        limits: {
            fileSize: MAX_FILE_SIZE, // 50MB per file
            files: MAX_FILES, // Max 10 files
            fieldSize: 1024 * 1024 // 1MB for text fields
        }
    });
    
    logger.info(`Starting multipart form parsing for ${operation} request`);

    bb.on('file', (name, file, info) => {
        const { filename, mimeType } = info;
        
        console.log(`🎯 FILE RECEIVED - Field name: ${name}, Filename: ${filename}, MimeType: ${mimeType}`);
        logger.info(`Received file upload - field: ${name}, filename: ${filename}, mimeType: ${mimeType}`);
        
        // Track file size as we receive chunks
        let fileSize = 0;
        file.on('data', (chunk) => {
            fileSize += chunk.length;
        });
        
        // Validate file type with specific allowed types
        const isValidType = ALLOWED_MIME_TYPES.includes(mimeType);
        
        if (!isValidType) {
            logger.warn(`Rejected file ${filename} with mime type ${mimeType}. Allowed types: ${ALLOWED_MIME_TYPES.join(', ')}`);
            file.resume(); // Discard the file
            return;
        }
        
        logger.info(`File ${filename} validation passed, starting S3 upload...`);

        let uuid = uuidv4();
        
        try {
            const parallelUploads3 = new Upload({
                client: s3,
                params: { 
                    Bucket: config.aws.s3Bucket.bucketName,
                    Key: `${uuid}-${filename}`,
                    Body: file,
                    ContentType: mimeType
                },
            });

            let uploadPromise = parallelUploads3.done()
                .then(async (result) => {  
                    logger.info(`Upload successful for ${filename}:`, result.Location);
                    
                    const fileRecord = {
                        filename: result.Location, // Store S3 URL as filename for retrieval
                        key: `${uuid}-${filename}`,
                        location: result.Location,
                        mimeType,
                        fileSize: fileSize // Use tracked file size from stream
                    };
                    
                    try {
                        let dbResult = await createRecord('account_files', {
                            workspaceId: workspaceId, 
                            filename: fileRecord.filename, // S3 URL stored here
                            fileSize: fileRecord.fileSize,
                            mimeType: fileRecord.mimeType, 
                            s3Location: fileRecord.location
                        }, logger);
                        fileRecord.fileId = dbResult.data[0].id;
                        return fileRecord;
                    } catch(error) {
                        logger.error('Database insert error:', error);
                        throw error;
                    }
                })
                .catch((error) => {
                    logger.error(`Upload failed for ${filename}:`, error);
                    throw error;
                });

            promiseArr.push(uploadPromise);

        } catch(e) {
            logger.error('Upload setup error:', e);
            promiseArr.push(Promise.reject(e));
        }
    });

    bb.on('field', (name, val) => {
        hasFormData = true;
        console.log(`📝 FIELD RECEIVED - Field name: ${name}, Value length: ${val.length}`);
        console.log(`📝 Field value preview:`, val.substring(0, 200));
        logger.info(`Received form field - name: ${name}, value length: ${val.length}`);
        
        // Only parse the 'data' field as JSON (matches frontend FormData.append('data', JSON.stringify(postData)))
        if (name !== 'data') {
            console.log(`ℹ️ Ignoring non-data field: ${name}`);
            return;
        }
        
        try {
            let formJson = JSON.parse(val);
            console.log(`✅ Parsed form data:`, formJson);
            logger.info(`Parsed form data:`, { 
                mediaAccountId: formJson.mediaAccountId, 
                provider: formJson.provider, 
                postDate: formJson.postDate, 
                textLength: formJson.text?.length 
            });
            const {mediaAccountId, provider, text, postDate, externalLink, asOrganization, timezone} = formJson;
            
            // Validate input
            console.log('🔍 Validating form data:', JSON.stringify(formJson, null, 2));
            const validationErrors = validatePostData(formJson);
            if (validationErrors.length > 0) {
                console.log('❌ Validation failed:', validationErrors);
                logger.error('Validation failed:', validationErrors);
                const error = new Error(`Validation failed: ${validationErrors.join(', ')}`);
                promiseArr.push(Promise.reject(error));
                return;
            }
            
            console.log('✅ Validation passed!');
            
            // Sanitize inputs
            postValues = {};
            if (mediaAccountId) postValues.mediaAccountId = sanitizeInput(mediaAccountId);
            if (provider) postValues.provider = sanitizeInput(provider);
            if (text) postValues.text = sanitizeInput(text);
            if (externalLink) postValues.externalLink = sanitizeInput(externalLink);
            if (asOrganization) postValues.asOrganization = sanitizeInput(asOrganization);
            if (timezone) postValues.timezone = sanitizeInput(timezone);
            
            console.log('🔧 Sanitized postValues:', postValues);
            
            if (postDate) {
                try {
                    // Validate and parse postDate
                    const parsedDate = new Date(postDate);
                    
                    if (isNaN(parsedDate.getTime())) {
                        throw new Error('Invalid date format');
                    }
                    
                    logger.info("Parsed postDate:", parsedDate.toISOString());
                    postValues.postDate = parsedDate.toISOString();
                    console.log('📅 PostDate set to:', postValues.postDate);
                } catch (dateError) {
                    console.log('❌ Date parsing error:', dateError);
                    logger.error('Date parsing error:', dateError);
                    promiseArr.push(Promise.reject(new Error('Invalid date format')));
                    return;
                }
            }
            
            console.log('📦 Final postValues:', postValues);
            
            let postPromise = async () => {
                try {
                    console.log('💾 Creating/updating post in database...');
                    console.log('📦 Post values to save:', JSON.stringify(postValues, null, 2));
                    console.log('🔍 IsUpdate:', isUpdate, 'PostId:', formJson.postId);
                    
                    let output;
                    if (isUpdate && formJson.postId) {
                        console.log('🔄 Updating post:', formJson.postId);
                        // Update existing post
                        output = await updateRecord("scheduled_posts", formJson.postId, postValues, logger);
                        console.log('✅ Post updated successfully:', JSON.stringify(output, null, 2));
                        return { post: output.data[0], error: null };
                    } else {
                        console.log('➕ Creating new post with createRecord...');
                        // Create new post
                        output = await createRecord("scheduled_posts", postValues, logger);
                        console.log('✅ Post created successfully:', JSON.stringify(output, null, 2));
                        
                        if (!output || !output.data || output.data.length === 0) {
                            console.log('❌ No data returned from createRecord!');
                            throw new Error('No data returned from database create operation');
                        }
                        
                        return { post: output.data[0], error: null };
                    }
                } catch(e) {
                    console.log('❌ Database operation error:', e);
                    console.log('❌ Error stack:', e.stack);
                    logger.error('Database operation error:', e);
                    throw e;
                }
            };

            promiseArr.push(postPromise());
            console.log('📌 Post promise added to array. Total promises:', promiseArr.length);

        } catch (parseError) {
            console.log('❌ JSON parsing error:', parseError);
            logger.error('JSON parsing error:', parseError);
            promiseArr.push(Promise.reject(new Error('Invalid JSON in form data')));
        }
    });

    bb.on('close', async () => {
        console.log(`🏁 FORM PARSING COMPLETE - Promises: ${promiseArr.length}, Has form data: ${hasFormData}`);
        logger.info(`Done parsing form! Promises collected: ${promiseArr.length}, Has form data: ${hasFormData}`);
        
        if (!hasFormData) {
            console.log('❌ No form data received');
            return res.status(400).json({ success: false, error: 'No form data received' });
        }

        if (promiseArr.length === 0) {
            console.log('❌ No valid data to process');
            return res.status(400).json({ success: false, error: 'No valid data to process' });
        }

        try {
            console.log(`⏳ Waiting for ${promiseArr.length} promises to resolve...`);
            logger.info(`Waiting for ${promiseArr.length} promises to resolve...`);
            const results = await Promise.all(promiseArr);
            console.log(`✅ All promises resolved. Results count: ${results.length}`);
            console.log('📊 Results:', JSON.stringify(results, null, 2));
            logger.info(`All promises resolved. Results count: ${results.length}`);

            let fileIdArr = [];
            let filesData = []; // Store complete file data including S3 URLs
            let postId = '';
            
            results.forEach((obj, index) => {
                console.log(`📊 Processing result ${index}:`, JSON.stringify(obj, null, 2));
                if (obj && 'fileId' in obj) {
                    console.log('📎 Found file:', obj.fileId);
                    fileIdArr.push(obj.fileId);
                    // Store file data for response
                    filesData.push({
                        id: obj.fileId,
                        url: obj.location,
                        filename: obj.key,
                        mimeType: obj.mimeType,
                        fileSize: obj.fileSize
                    });
                } else if (obj && 'post' in obj) {
                    console.log('📝 Found post:', obj.post.id);
                    postId = obj.post.id;
                } else {
                    console.log('❓ Unknown result object:', obj);
                }
            });
            
            console.log('📊 Extraction complete - PostId:', postId, 'FileIds:', fileIdArr);
            
            // Create post if not already created
            if (postId === '' && Object.keys(postValues).length > 0) {
                try {
                    console.log('➕ No post in results, creating fallback post with values:', postValues);
                    const postResult = await createRecord("scheduled_posts", postValues, logger);
                    postId = postResult.data[0].id;
                    console.log('✅ Fallback post created with ID:', postId);
                    logger.info(`Created new post with ID: ${postId}`);
                } catch (postError) {
                    console.log('❌ Failed to create fallback post:', postError);
                    logger.error('Failed to create post record:', postError);
                    throw postError;
                }
            }
            
            // Link files to post
            if (fileIdArr.length > 0 && postId) {
                console.log(`🔗 Linking ${fileIdArr.length} files to post ${postId}...`);
                
                // Bulk insert using a single query instead of multiple individual inserts
                const values = [];
                const placeholders = [];
                let paramIndex = 1;
                
                fileIdArr.forEach((fileId) => {
                    values.push(postId, fileId);
                    placeholders.push(`($${paramIndex}, $${paramIndex + 1})`);
                    paramIndex += 2;
                });
                
                const bulkInsertQuery = {
                    text: `INSERT INTO "post_files" ("postId", "fileId") VALUES ${placeholders.join(', ')}`,
                    values: values
                };
                
                await rawQuery(bulkInsertQuery, logger);
                console.log('✅ Files linked successfully');
            } else {
                console.log('ℹ️ No files to link. FileIds:', fileIdArr.length, 'PostId:', postId);
            }

            console.log('🎉 SUCCESS! Sending response...');
            res.status(200).json({ 
                success: true, 
                error: null,
                postId: postId,
                filesUploaded: fileIdArr.length,
                files: filesData // Include file URLs for frontend to display
            });

            // Notify worker of the post create/update
            try {
                const manager = getManager();
                if (manager && workspaceId && postValues.mediaAccountId) {
                    const action = isUpdate ? 'update' : 'create';
                    manager.sendFormUpdate(workspaceId, postValues.mediaAccountId, action, 'post', postId);
                    manager.emitWorkerEvent(workspaceId, postValues.mediaAccountId, 'post_updated', { action, postId });
                }
            } catch (notifyErr) {
                logger.warn('Failed to notify worker after multipart post operation', { error: notifyErr.message });
            }

        } catch (error) {
            console.log('❌ Operation error:', error);
            logger.error(`${operation} operation error:`, error);
            res.status(500).json({ 
                success: false, 
                error: `Post ${operation} failed: ${error.message}`
            });
        }
    });

    bb.on('error', (error) => {
        logger.error('Busboy parsing error:', error);
        res.status(500).json({ 
            success: false, 
            error: 'Form parsing failed'
        });
    });

    req.pipe(bb);
}

// Helper function for create operations (JSON requests)
async function performCreateOperation(postValues, res) {
    try {
        const result = await createRecord("scheduled_posts", postValues, logger);
        logger.info(`Post created successfully with ID: ${result.data[0].id}`);
        
        res.status(201).json({
            success: true,
            message: 'Post created successfully',
            data: {
                id: result.data[0].id,
                mediaAccountId: result.data[0].mediaAccountId,
                text: result.data[0].text,
                postDate: result.data[0].postDate,
                provider: result.data[0].provider,
                externalLink: result.data[0].externalLink
            }
        });
    } catch (error) {
        logger.error('Create operation failed:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to create post',
            details: error.message
        });
    }
}

// Helper function for update operations (JSON requests)
async function performUpdateOperation(postValues, res, postId) {
    try {
        if (!postId) {
            return res.status(400).json({
                success: false,
                error: 'Post ID is required for updates'
            });
        }

        const result = await updateRecord("scheduled_posts", postId, postValues, logger);
        
        if (!result || !result.data || result.data.length === 0) {
            return res.status(404).json({
                success: false,
                error: 'Post not found'
            });
        }

        logger.info(`Post updated successfully: ${postId}`);
        
        res.status(200).json({
            success: true,
            message: 'Post updated successfully',
            data: {
                id: result.data[0].id,
                mediaAccountId: result.data[0].mediaAccountId,
                text: result.data[0].text,
                postDate: result.data[0].postDate,
                provider: result.data[0].provider,
                externalLink: result.data[0].externalLink
            }
        });
    } catch (error) {
        logger.error('Update operation failed:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to update post',
            details: error.message
        });
    }
}

// Create post endpoint
router.post('/create', (req, res) => {
    trackRequest(req, 'create_post');
    console.log('🚀 CREATE POST ENDPOINT HIT');
    console.log('📋 Headers:', JSON.stringify({
        'content-type': req.get('Content-Type'),
        'x-api-key': req.get('X-API-Key') ? 'Present' : 'Missing',
        'x-workspace-id': req.get('X-Workspace-Id')
    }));
    console.log('🔑 WorkspaceId from middleware:', req.workspaceId)
    handlePostOperation(req, res, false);
});

// Update post endpoint
router.post('/update', (req, res) => {
    trackRequest(req, 'update_post');
    handlePostOperation(req, res, true);
});

// Delete post endpoint
router.post('/delete', async (req, res) => {
    const requestId = trackRequest(req, 'delete_post');
    logger.info(`[${requestId}] Delete post endpoint called`);

    const workspaceId = req.workspaceId;
    const { postId } = req.body;
    
    // Validate workspace ID is available
    if (!workspaceId) {
        return res.status(400).json({ 
            success: false, 
            error: 'Workspace ID is required but not found in request' 
        });
    }

    // Input validation
    if (!postId) {
        return res.status(400).json({ 
            success: false, 
            error: 'Post ID is required' 
        });
    }

    try {
        // Get associated files
        const files = await readRecord('post_files', { postId: postId }, logger);
        
        const deletePromises = [];

        // Delete files from S3 if they exist
        if (files && files.data && files.data.length > 0) {
            const s3Keys = [];
            const fileIds = files.data.map(file => file.fileId);
            
            // Bulk fetch all file details in one query
            if (fileIds.length > 0) {
                try {
                    const fileDetailsQuery = {
                        text: `SELECT id, "s3Location" FROM "account_files" WHERE id = ANY($1::text[])`,
                        values: [fileIds]
                    };
                    const fileDetailsResult = await rawQuery(fileDetailsQuery, logger);
                    
                    if (fileDetailsResult && fileDetailsResult.data && fileDetailsResult.data.length > 0) {
                        // Extract S3 keys from file details
                        for (const fileDetail of fileDetailsResult.data) {
                            let s3Key = fileDetail.s3Location;
                            // Extract key from URL if it's a full URL
                            if (s3Key.startsWith('http://') || s3Key.startsWith('https://')) {
                                try {
                                    const url = new URL(s3Key);
                                    s3Key = decodeURIComponent(url.pathname.substring(1));
                                } catch (urlError) {
                                    s3Key = s3Key.split('/').pop();
                                }
                            }
                            s3Keys.push(s3Key);
                        }
                    }
                    
                    // Delete files from S3 in batch
                    if (s3Keys.length > 0) {
                        const s3DeletePromise = deleteMultipleFilesFromS3(s3Keys)
                            .catch(s3Error => {
                                logger.error('S3 deletion failed:', s3Error);
                                // Don't fail the whole operation if S3 delete fails
                                return null;
                            });
                        deletePromises.push(s3DeletePromise);
                    }
                    
                    // Delete all account_files in one query
                    const accountFilesDeletePromise = deleteManyRecords('account_files', { id: fileIds }, logger);
                    deletePromises.push(accountFilesDeletePromise);
                    
                } catch (fileError) {
                    logger.error('Error processing files:', fileError);
                }
            }
        }

        // Delete post-file relationships
        const postFilesDeletePromise = deleteManyRecords('post_files', { postId: [postId] }, logger);
        deletePromises.push(postFilesDeletePromise);

        // Delete the main post record
        const postDeletePromise = deleteManyRecords('scheduled_posts', { id: [postId] }, logger);
        deletePromises.push(postDeletePromise);

        // Execute all deletions
        await Promise.all(deletePromises);

        logger.info(`Successfully deleted post ${postId} and ${files?.data?.length || 0} associated files`);

        // Notify worker of the deletion
        try {
            const manager = getManager();
            if (manager && workspaceId) {
                // Look up the mediaAccountId from the post before it was deleted — use request body if provided
                const mediaAccountId = req.body.mediaAccountId;
                if (mediaAccountId) {
                    manager.sendFormUpdate(workspaceId, mediaAccountId, 'delete', 'post', postId);
                    manager.emitWorkerEvent(workspaceId, mediaAccountId, 'post_updated', { action: 'delete', postId });
                }
            }
        } catch (notifyErr) {
            logger.warn('Failed to notify worker of post deletion', { error: notifyErr.message });
        }

        res.status(200).json({ 
            success: true, 
            error: null,
            deletedPostId: postId,
            deletedFilesCount: files?.data?.length || 0
        });

    } catch (error) {
        logger.error(`Delete failed for post ${postId}:`, error);
        res.status(500).json({ 
            success: false, 
            error: `Delete operation failed: ${error.message}`
        });
    }
});

// GET endpoint to retrieve all posts for a workspace
router.get('/', async (req, res) => {
    try {
        const workspaceId = req.workspaceId;
        const mediaAccountId = req.query.mediaAccountId; // Optional filter by media account
        
        if (!workspaceId) {
            return res.status(400).json({
                success: false,
                error: 'Workspace ID is required'
            });
        }

        // Query posts - if mediaAccountId provided, use it; otherwise get all for workspace
        let posts;
        if (mediaAccountId) {
            posts = await readRecord("scheduled_posts", { mediaAccountId: mediaAccountId }, logger);
        } else {
            // Need to query through MediaAccount to get workspace posts
            // Use raw query for JOIN
            const query = {
                text: `SELECT p.* FROM scheduled_posts p 
                       INNER JOIN "MediaAccount" ma ON p."mediaAccountId" = ma.id 
                       WHERE ma."workspaceId" = $1 
                       ORDER BY p."postDate" ASC`,
                values: [workspaceId]
            };
            posts = await rawQuery(query, logger);
        }
        
        const postsData = posts.data || [];
        logger.info(`Retrieved ${postsData.length} posts for workspace ${workspaceId}`);
        
        res.status(200).json({
            success: true,
            message: `Found ${postsData.length} posts`,
            data: postsData.map(post => ({
                id: post.id,
                mediaAccountId: post.mediaAccountId,
                text: post.text,
                postDate: post.postDate,
                provider: post.provider,
                externalLink: post.externalLink,
                asOrganization: post.asOrganization,
                posted: post.posted,
                createdAt: post.createdAt,
                updatedAt: post.updatedAt
            }))
        });

    } catch (error) {
        logger.error('Failed to retrieve posts:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to retrieve posts',
            details: error.message
        });
    }
});

// GET endpoint to retrieve a specific post by ID
router.get('/:id', async (req, res) => {
    try {
        const workspaceId = req.workspaceId;
        const postId = req.params.id;

        if (!workspaceId) {
            return res.status(400).json({
                success: false,
                error: 'Workspace ID is required'
            });
        }

        if (!postId) {
            return res.status(400).json({
                success: false,
                error: 'Post ID is required'
            });
        }

        const posts = await readRecord("scheduled_posts", { id: postId }, logger);

        if (!posts || !posts.data || posts.data.length === 0) {
            return res.status(404).json({
                success: false,
                error: 'Post not found'
            });
        }

        const post = posts.data[0];
        
        // Verify the post belongs to this workspace
        const query = {
            text: `SELECT ma."workspaceId" FROM "MediaAccount" ma 
                   WHERE ma.id = $1`,
            values: [post.mediaAccountId]
        };
        const workspaceCheck = await rawQuery(query, logger);
        
        if (!workspaceCheck.data || workspaceCheck.data.length === 0 || 
            workspaceCheck.data[0].workspaceId !== workspaceId) {
            return res.status(403).json({
                success: false,
                error: 'Access denied to this post'
            });
        }

        logger.info(`Retrieved post ${postId} for workspace ${workspaceId}`);

        res.status(200).json({
            success: true,
            message: 'Post found',
            data: {
                id: post.id,
                mediaAccountId: post.mediaAccountId,
                text: post.text,
                postDate: post.postDate,
                provider: post.provider,
                externalLink: post.externalLink,
                asOrganization: post.asOrganization,
                posted: post.posted,
                createdAt: post.createdAt,
                updatedAt: post.updatedAt
            }
        });

    } catch (error) {
        logger.error(`Failed to retrieve post ${req.params.uuid}:`, error);
        res.status(500).json({
            success: false,
            error: 'Failed to retrieve post',
            details: error.message
        });
    }
});

module.exports = router;