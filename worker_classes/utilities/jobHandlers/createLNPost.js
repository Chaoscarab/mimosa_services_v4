const { parentPort } = require('worker_threads');
let {remainingCheck} = require('./jobUtilities/remainingCheck');
const { rawQuery, readRecord, updateRecord, deleteManyRecords } = require('../../../utilities/database/postgres/queries/CorePgCRUD');
const { getPosts } = require('../../../utilities/database/postgres/query_builders/queryBuilder');
const { createLNPost: createPostAPI } = require('../fetch_requests/createPost');
const { testReport } = require('../../../utilities/reporting/testReport');
const { deleteMultipleFilesFromS3 } = require('../../../utilities/aws/s3_bucket/s3BucketCRUD');

async function createLNPost () {
    
    //logic to get linkedin search id based on type
    
    let apiParams = null; // Declare outside try block to avoid reference errors
    
    try{

        // Get API limits for creating posts
        apiParams = await this.getApiMethod('LINKEDIN_CREATE_POST');
        let apiCheck = remainingCheck(apiParams);

        if(!apiCheck.canCall){
            throw new Error('API limits exceeded for creating posts');
        }
 
        // Get scheduled posts for today
        let query = getPosts(this.mediaAccountId);
        this.logger.info(`Querying posts for mediaAccountId: ${this.mediaAccountId}`);
        let postsResult = await rawQuery(query, this.logger);

        if(!postsResult.success || postsResult.rowCount === 0){
            this.logger.info('No posts scheduled for today', { 
                success: postsResult.success, 
                rowCount: postsResult.rowCount,
                mediaAccountId: this.mediaAccountId 
            });
            return { success: true, message: 'No posts to create', errors: null };
        }

        const posts = postsResult.data[0];
        this.logger.info(`Found post to create: ${posts.id}`);

        let successCount = 0;
        let failureCount = 0;
        const errors = [];


            try {
                // Get attached files for this post
                let filesResult = await readRecord('post_files', {postId: posts.id}, this.logger);
                let attachments = [];
                let accountFilesMap = new Map(); // Store account files for reuse in cleanup

                // Build attachments array from files
                if(filesResult.success && filesResult.rowCount > 0){
                    this.logger.info(`Post ${posts.id} has ${filesResult.rowCount} attachments`);
                    
                    // Extract all file IDs and fetch in a single query
                    const fileIds = filesResult.data.map(fileLink => fileLink.fileId);
                    
                    if(fileIds.length > 0){
                        // Single query to fetch all account_files at once
                        const accountFilesQuery = {
                            text: `SELECT * FROM "account_files" WHERE id = ANY($1::text[])`,
                            values: [fileIds]
                        };
                        const accountFilesResult = await rawQuery(accountFilesQuery, this.logger);
                        
                        if(accountFilesResult.success && accountFilesResult.rowCount > 0){
                            // Build a map for quick lookup and store for later cleanup
                            accountFilesResult.data.forEach(file => {
                                accountFilesMap.set(file.id, file);
                            });
                            
                            // Build attachments array
                            for (const fileLink of filesResult.data) {
                                const file = accountFilesMap.get(fileLink.fileId);
                                if(file){
                                    attachments.push({
                                        s3Location: file.s3Location,
                                        filename: file.filename,
                                        mimeType: file.mimeType
                                    });
                                }
                            }
                        }
                    }
                }

                // Prepare post data
                const postData = {
                    id: posts.id,
                    text: posts.text,
                    account_id: this.id,
                    asOrganization: posts.asOrganization,
                    externalLink: posts.externalLink,
                    deleteAfterPost: false
                };

                // Only include attachments when there are actual files to send
                if (attachments.length > 0) {
                    postData.attachments = attachments;
                }

                this.logger.info(`Creating LinkedIn post ${posts.id}`, {
                    hasText: !!posts.text,
                    attachmentCount: attachments.length,
                    asOrganization: posts.asOrganization
                });

                this.logger.info(`Waiting for rate limit delay: ${apiParams.delay_min}ms to ${apiParams.delay_max}ms`);
                let timeoutPromise = this.timeoutHandler.createProcessorPromise(apiParams.delay_min, apiParams.delay_max);
                let timeoutRes = await timeoutPromise;

                if(timeoutRes === 'interrupted'){
                    this.logger.warn('Post creation interrupted during delay wait', { postId: posts.id });
                    return { success: false, message: 'Post creation interrupted', errors};
                }
                
                this.logger.info(`Rate limit delay completed, calling Unipile API`);

                // Call the createPost API
                this.sendNotification(`Creating LinkedIn post${posts.text ? ': "' + posts.text.substring(0, 50) + (posts.text.length > 50 ? '...' : '') + '"' : ''}`);
                const result = await createPostAPI(postData, this.logger);

                if(result.error){
                    this.logger.error(`Failed to create post ${posts.id}:`, result.error);
                    
                    // Check if error is non-retryable and pause worker
                    if(result.error.isRetryable === false){
                        this.logger.error('Non-retryable error detected - pausing worker', {
                            postId: posts.id,
                            status: result.error.status,
                            type: result.error.type,
                            message: result.error.message,
                            shouldReauth: result.error.shouldReauth
                        });
                        this.pause();
                        return { success: false, message: 'Worker paused due to non-retryable error', error: result.error };
                    }
                    
                    failureCount++;
                    errors.push({
                        postId: posts.id,
                        error: result.error
                    });
                    throw new Error('Post creation failed');
                }

                // Success! Now clean up files and database records
                this.logger.info(`Post ${posts.id} created successfully, starting cleanup`);
                
                // Delete files from S3 if attachments exist
                if(filesResult.success && filesResult.rowCount > 0){
                    try {
                        // Collect S3 keys and file IDs for cleanup (reuse accountFilesMap)
                        const s3KeysToDelete = [];
                        const fileIdsToDelete = [];
                        
                        for (const fileLink of filesResult.data) {
                            const file = accountFilesMap.get(fileLink.fileId);
                            
                            if(file){
                                // Extract S3 key from URL if needed
                                let s3Key = file.s3Location;
                                if (s3Key.startsWith('http://') || s3Key.startsWith('https://')) {
                                    try {
                                        const url = new URL(s3Key);
                                        s3Key = decodeURIComponent(url.pathname.substring(1));
                                    } catch (urlError) {
                                        this.logger.warn(`Failed to parse S3 URL for file ${file.id}:`, urlError);
                                    }
                                }
                                s3KeysToDelete.push(s3Key);
                                fileIdsToDelete.push(fileLink.fileId);
                            }
                        }
                        
                        // Delete files from S3
                        if(s3KeysToDelete.length > 0){
                            await deleteMultipleFilesFromS3(s3KeysToDelete);
                            this.logger.info(`Deleted ${s3KeysToDelete.length} files from S3 after successful post`);
                        }
                        
                        // Execute bulk database deletions (post_files has composite PK: fileId + postId, no id column)
                        const deletionResults = await Promise.allSettled([
                            deleteManyRecords('post_files', { postId: [posts.id] }, this.logger),
                            fileIdsToDelete.length > 0 ? deleteManyRecords('account_files', { id: fileIdsToDelete }, this.logger) : Promise.resolve({ success: true, rowCount: 0 })
                        ]);
                        
                        const deletionFailures = deletionResults.filter(result => result.status === 'rejected');
                        
                        if(deletionFailures.length > 0){
                            this.logger.warn(`${deletionFailures.length} bulk deletion(s) failed:`, 
                                deletionFailures.map(f => f.reason)
                            );
                        } else {
                            const postFilesDeleted = deletionResults[0].status === 'fulfilled' ? deletionResults[0].value.rowCount : 0;
                            const accountFilesDeleted = deletionResults[1].status === 'fulfilled' ? deletionResults[1].value.rowCount : 0;
                            this.logger.info(`Successfully deleted ${postFilesDeleted} post_files and ${accountFilesDeleted} account_files entries`);
                        }
                        
                    } catch (cleanupError) {
                        this.logger.warn('Error during post-creation cleanup:', cleanupError);
                        // Don't fail the whole operation if cleanup fails
                    } finally {
                        // Explicitly clear the map to help garbage collection
                        accountFilesMap.clear();
                    }
                }
                
                // Update the post as posted
                await updateRecord('scheduled_posts', posts.id, { posted: new Date() }, this.logger);

                // Notify main thread so manager can emit post_updated to frontend
                if (parentPort) {
                    parentPort.postMessage({
                        type: 'postCompleted',
                        postId: posts.id,
                        mediaAccountId: this.mediaAccountId
                    });
                }

                this.logger.info(`Successfully created post ${posts.id}`);
                successCount++;

                // Update API call counts
                let calls_made_day = apiParams.calls_made_day + 1;
                let calls_made_week = apiParams.calls_made_week + 1;
                let calls_made_month = apiParams.calls_made_month + 1;
                await this.sqlite.helpers.updateApiLimit(
                    apiParams.id, 
                    apiParams.limit_day, 
                    apiParams.limit_week,
                    apiParams.limit_month,
                    apiParams.limit_set_day,
                    apiParams.limit_set_week,
                    apiParams.limit_set_month,
                    apiParams.delay_min,
                    apiParams.delay_max,
                    apiParams.priority,
                    apiParams.week_constraint,
                    apiParams.day_constraint,
                    apiParams.active,
                    calls_made_day, 
                    calls_made_week,
                    calls_made_month
                );

                if(calls_made_day >= apiParams.limit_day || calls_made_week >= apiParams.limit_week || calls_made_month >= apiParams.limit_month){
                    this.logger.info('Create Post API limits reached after update');
                    this.apiLimitReachedCleanup('LINKEDIN_CREATE_POST');
                }
                // Add delay between posts to respect rate limits
                this.currentTask = null;


            

            } catch (postError) {
                this.logger.error(`Error processing post ${posts.id}:`, postError);
                failureCount++;
                errors.push({
                    postId: posts.id,
                    error: postError.message
                });
            }
        

        this.logger.info(`Post creation complete: ${successCount} successful, ${failureCount} failed`);

        if(successCount > 0 && failureCount === 0){
            if(this.date){
                testReport({ api: 'Create_Post', day: new Date().getDay(), newWeek: new Date().getDay() === 0? true : false, message: 'Post created successfully' });
            }
            return { success: true, message: 'Post created successfully', errors: null };
        } else if(failureCount > 0){
            return { success: false, message: 'Post creation failed', errors };
        }
        return { success: true, message: 'No posts to create', errors: null };
       
    } catch (error) {
        this.logger.error('LinkedIn post creation error:', {
            message: error.message,
            stack: error.stack,
            apiParams: apiParams ? {
                id: apiParams.id,
                calls_made_day: apiParams.calls_made_day,
                calls_made_week: apiParams.calls_made_week,
                limit_day: apiParams.limit_day,
                limit_week: apiParams.limit_week
            } : 'not_loaded'
        });
        throw error;
    }
}

module.exports = {createLNPost}