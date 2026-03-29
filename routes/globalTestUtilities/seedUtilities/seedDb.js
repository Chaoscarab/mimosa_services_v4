/**
 * Database Seeding Functions for 4-Week Test Data
 * Creates test accounts, scheduled posts, and invite sequences
 */

require('module-alias/register');
const fs = require('fs');
const path = require('path');
const { createId } = require('@paralleldrive/cuid2');

// Import config and dependencies with better error handling
let config, createRecord, readRecord, rawQuery, deleteManyRecords, Upload, s3, AppLogger, logger;

try {
    config = require('@config');
    ({ createRecord, readRecord, rawQuery, deleteManyRecords } = require('../../../utilities/database/postgres/queries/CorePgCRUD'));
    ({ Upload } = require('@aws-sdk/lib-storage'));
    ({ s3 } = require('../../../utilities/aws/s3_bucket/s3Client'));
    ({ AppLogger } = require('../../../utilities/winston/winston'));
    
    logger = new AppLogger({ ...config.winston, logDir: `${config.winston.logDir}/test-seed` });
} catch (error) {
    console.error('Error loading dependencies:', error.message);
    console.error('Make sure you run this from the project root directory');
    throw error;
}

/**
 * Calculate the next Sunday from a given date
 */
function getNextSunday(date = new Date()) {
    const result = new Date(date);
    const dayOfWeek = result.getDay();
    const daysUntilSunday = dayOfWeek === 0 ? 7 : 7 - dayOfWeek;
    result.setDate(result.getDate() + daysUntilSunday);
    result.setHours(0, 0, 0, 0);
    return result;
}

/**
 * Check if a date is a weekday (Monday-Friday)
 */
function isWeekday(date) {
    const day = date.getDay();
    return day >= 1 && day <= 5;
}

/**
 * Create a test user account with all dependencies
 */
async function createTestUser() {
    try {
        logger.info('Creating test user account...');
        
        const testUser = {
            email: `test-user-${Date.now()}@mimosa-test.local`,
            first_name: 'Test',
            last_name: 'User',
            name: 'Test User',
            hashed_password: '$2a$10$test.hash.for.seeding.purposes.only',
            is_admin: false,
            emailVerified: new Date()
        };

        const userResult = await createRecord('User', testUser, logger);
        logger.info(`Test user created: ${userResult.data[0].id}`);
        
        return userResult.data[0];
    } catch (error) {
        logger.error('Failed to create test user:', error);
        throw error;
    }
}

/**
 * Create a test workspace for the user
 */
async function createTestWorkspace(userId) {
    try {
        logger.info('Creating test workspace...');
        
        // First create an org and membership for the user
        const testOrg = {
            name: `Test Org ${Date.now()}`
        };
        const orgResult = await createRecord('Organization', testOrg, logger);
        const orgId = orgResult.data[0].id;
        await createRecord('OrganizationMember', { organizationId: orgId, userId, role: 'owner' }, logger);

        const testWorkspace = {
            organizationId: orgId,
            name: `Test Workspace ${Date.now()}`
        };

        const workspaceResult = await createRecord('Workspace', testWorkspace, logger);
        logger.info(`Test workspace created: ${workspaceResult.data[0].id}`);
        
        return workspaceResult.data[0];
    } catch (error) {
        logger.error('Failed to create test workspace:', error);
        throw error;
    }
}

/**
 * Create a test MediaAccount with all dependencies
 * Returns: { user, workspace, mediaAccount }
 */
async function createTestMediaAccount() {
    try {
        logger.info('Starting test MediaAccount creation...');
        
        // 1. Create test user
        const user = await createTestUser();
        
        // 2. Create test workspace
        const workspace = await createTestWorkspace(user.id);
        
        // 3. Create MediaAccount
        const mediaAccount = {
            workspaceId: workspace.id,
            provider: 'linkedin',
            providerId: `test-provider-${Date.now()}`,
            name: `Test LinkedIn Account ${Date.now()}`,
            synced: true,
            status: 'connected',
            subscriptionStatus: 'active'
        };

        const mediaAccountResult = await createRecord('MediaAccount', mediaAccount, logger);
        const createdMediaAccount = mediaAccountResult.data[0];
        logger.info(`Test MediaAccount created: ${createdMediaAccount.id}`);
        
        // 4. Create API limits for the MediaAccount
        const apiLimits = [
            {
                mediaAccountId: createdMediaAccount.id,
                apiLabel: 'LINKEDIN_CREATE_POST',
                calls_made_day: 0,
                calls_made_week: 0,
                calls_made_month: 0,
                limit_day: 1,
                limit_week: 5,
                limit_month: 20,
                limit_set_day: null,
                limit_set_week: null,
                limit_set_month: null,
                delay_min: 300000,
                delay_max: 600000,
                priority: 1,
                week_constraint: false,
                day_constraint: false,
                active: true
            },
            {
                mediaAccountId: createdMediaAccount.id,
                apiLabel: 'LINKEDIN_INVITE_CLASSIC',
                calls_made_day: 0,
                calls_made_week: 0,
                calls_made_month: 0,
                limit_day: 15,
                limit_week: 100,
                limit_month: 400,
                limit_set_day: null,
                limit_set_week: null,
                limit_set_month: null,
                delay_min: 45000,
                delay_max: 120000,
                priority: 2,
                week_constraint: false,
                day_constraint: true,
                active: true
            },
            {
                mediaAccountId: createdMediaAccount.id,
                apiLabel: 'LINKEDIN_CLASSIC_PEOPLE_SEARCH',
                calls_made_day: 0,
                calls_made_week: 0,
                calls_made_month: 0,
                limit_day: 20,
                limit_week: 100,
                limit_month: 500,
                limit_set_day: null,
                limit_set_week: null,
                limit_set_month: null,
                delay_min: 60000,
                delay_max: 120000,
                priority: 3,
                week_constraint: false,
                day_constraint: true,
                active: true
            }
        ];

        for (const apiLimit of apiLimits) {
            await createRecord('ApiLimitsAndUsage', apiLimit, logger);
            logger.info(`API limit created: ${apiLimit.apiLabel}`);
        }
        
        logger.info('Test MediaAccount setup complete!');
        
        return {
            user,
            workspace,
            mediaAccount: createdMediaAccount
        };
    } catch (error) {
        logger.error('Failed to create test MediaAccount:', error);
        throw error;
    }
}

/**
 * Upload test image to S3
 */
async function uploadTestImageToS3(dayNumber) {
    try {
        // Image is in parent directory (globalTestUtilities/)
        const testImagePath = path.resolve(__dirname, '../testImage.png');
        
        if (!fs.existsSync(testImagePath)) {
            throw new Error(`Test image not found at: ${testImagePath}`);
        }

        const fileStream = fs.createReadStream(testImagePath);
        const fileName = `test-image-day-${dayNumber}.png`;
        const s3Key = `${createId()}-${fileName}`;

        logger.info(`Uploading test image to S3: ${fileName}`);

        const upload = new Upload({
            client: s3,
            params: {
                Bucket: config.aws.s3Bucket.bucketName,
                Key: s3Key,
                Body: fileStream,
                ContentType: 'image/png'
            }
        });

        const result = await upload.done();
        logger.info(`Test image uploaded: ${s3Key}`);

        return {
            key: s3Key,
            location: result.Location,
            fileName: fileName
        };
    } catch (error) {
        logger.error('Failed to upload test image:', {
            error: error.message,
            stack: error.stack,
            testImagePath: path.resolve(__dirname, 'testImage.png'),
            s3Config: {
                bucket: config.aws.s3Bucket.bucketName,
                region: config.aws.s3Bucket.bucketRegion
            }
        });
        throw error;
    }
}

/**
 * Seed scheduled posts for the next 30 days + days to next Sunday (weekdays only)
 * Creates posts with test images
 * @param {string} mediaAccountId - The media account ID
 * @param {string} workspaceId - The workspace ID
 * @param {Date} startDate - Optional start date for test simulations (defaults to today)
 */
async function seedScheduledPosts(mediaAccountId, workspaceId, startDate = null) {
    try {
        logger.info(`Seeding scheduled posts for MediaAccount: ${mediaAccountId}`);
        
        const today = startDate ? new Date(startDate) : new Date();
        today.setHours(0, 0, 0, 0);
        
        const nextSunday = getNextSunday(today);
        const totalDays = 30 + Math.ceil((nextSunday - today) / (1000 * 60 * 60 * 24));
        
        logger.info(`Creating posts for ${totalDays} days (30 days + ${totalDays - 30} days to next Sunday)`);
        
        const posts = [];
        let weekdayCount = 0;
        
        for (let i = 0; i < totalDays; i++) {
            const postDate = new Date(today);
            postDate.setDate(postDate.getDate() + i);
            
            // Only schedule posts on weekdays
            if (!isWeekday(postDate)) {
                logger.info(`Skipping ${postDate.toDateString()} (weekend)`);
                continue;
            }
            
            weekdayCount++;
            const dayNumber = i + 1;
            
            logger.info(`Creating post for day ${dayNumber}: ${postDate.toDateString()}`);
            
            // Upload test image
            const uploadedImage = await uploadTestImageToS3(dayNumber);
            
            // Create AccountFile record
            const accountFile = {
                workspaceId: workspaceId,
                filename: uploadedImage.fileName,
                fileSize: fs.statSync(path.resolve(__dirname, '../testImage.png')).size,
                mimeType: 'image/png',
                s3Location: uploadedImage.key
            };
            
            const fileResult = await createRecord('account_files', accountFile, logger);
            const createdFile = fileResult.data[0];
            logger.info(`AccountFile created: ${createdFile.id}`);
            
            // Create scheduled post
            const post = {
                mediaAccountId: mediaAccountId,
                text: `test post for date: ${postDate.toISOString().split('T')[0]}`,
                externalLink: `https://example.com/test-header-day-${dayNumber}`,
                provider: 'LINKEDIN',
                postDate: postDate.toISOString(),
                posted: null
            };
            
            const postResult = await createRecord('scheduled_posts', post, logger);
            const createdPost = postResult.data[0];
            logger.info(`Post created: ${createdPost.id} for ${postDate.toDateString()}`);
            
            // Link file to post
            const postFile = {
                fileId: createdFile.id,
                postId: createdPost.id
            };
            
            await createRecord('post_files', postFile, logger);
            logger.info(`Post linked to file`);
            
            posts.push({
                post: createdPost,
                file: createdFile
            });
        }
        
        logger.info(`Successfully seeded ${weekdayCount} scheduled posts (weekdays only)`);
        
        return posts;
    } catch (error) {
        logger.error('Failed to seed scheduled posts:', error);
        throw error;
    }
}

/**
 * Copy CPeopleSearch and ConnectionMessage entries for a new MediaAccount
 * Clones an existing search configuration with all its messages
 */
async function seedInviteSequence(targetMediaAccountId, sourceCPeopleSearchConnectionMessageId) {
    try {
        logger.info(`Seeding invite sequence for MediaAccount: ${targetMediaAccountId}`);
        logger.info(`Source CPeopleSearchConnectionMessage ID: ${sourceCPeopleSearchConnectionMessageId}`);
        
        // 1. Get the source CPeopleSearchConnectionMessage
        const sourceJoinResult = await readRecord(
            'cpeoplesearch_connectionmessage',
            { id: sourceCPeopleSearchConnectionMessageId },
            logger
        );
        
        if (!sourceJoinResult.data || sourceJoinResult.data.length === 0) {
            throw new Error(`CPeopleSearchConnectionMessage not found: ${sourceCPeopleSearchConnectionMessageId}`);
        }
        
        const sourceJoin = sourceJoinResult.data[0];
        logger.info(`Found source join record for PeopleSearch: ${sourceJoin.peopleSearchId}`);
        
        // 2. Get the source CPeopleSearch
        const sourcePeopleSearchResult = await readRecord(
            'cpeoplesearch',
            { id: sourceJoin.peopleSearchId },
            logger
        );
        
        if (!sourcePeopleSearchResult.data || sourcePeopleSearchResult.data.length === 0) {
            throw new Error(`CPeopleSearch not found: ${sourceJoin.peopleSearchId}`);
        }
        
        const sourcePeopleSearch = sourcePeopleSearchResult.data[0];
        logger.info(`Found source people search: ${sourcePeopleSearch.name}`);
        
        // 3. Get the source ConnectionMessage
        const sourceMessageResult = await readRecord(
            'connectionmessage',
            { id: sourceJoin.connectionMessageId },
            logger
        );
        
        if (!sourceMessageResult.data || sourceMessageResult.data.length === 0) {
            throw new Error(`ConnectionMessage not found: ${sourceJoin.connectionMessageId}`);
        }
        
        const sourceMessage = sourceMessageResult.data[0];
        logger.info(`Found source connection message: ${sourceMessage.name}`);
        
        // 4. Create new CPeopleSearch for target MediaAccount
        const newPeopleSearch = {
            mediaAccountId: targetMediaAccountId,
            name: `${sourcePeopleSearch.name} (Test Copy)`,
            keywords: sourcePeopleSearch.keywords,
            industry: sourcePeopleSearch.industry,
            location: sourcePeopleSearch.location,
            profile_language: sourcePeopleSearch.profile_language,
            network_distance: sourcePeopleSearch.network_distance,
            company: sourcePeopleSearch.company,
            past_company: sourcePeopleSearch.past_company,
            school: sourcePeopleSearch.school,
            service: sourcePeopleSearch.service,
            connection_of: sourcePeopleSearch.connection_of,
            followers_of: sourcePeopleSearch.followers_of,
            open_to: sourcePeopleSearch.open_to,
            advanced_first_name: sourcePeopleSearch.advanced_first_name,
            advanced_last_name: sourcePeopleSearch.advanced_last_name,
            advanced_title: sourcePeopleSearch.advanced_title,
            advanced_company: sourcePeopleSearch.advanced_company,
            advanced_school: sourcePeopleSearch.advanced_school,
            cursor: null, // Reset cursor for new search
            formState: 'active'
        };
        
        const newPeopleSearchResult = await createRecord('cpeoplesearch', newPeopleSearch, logger);
        const createdPeopleSearch = newPeopleSearchResult.data[0];
        logger.info(`Created new people search: ${createdPeopleSearch.id}`);
        
        // 5. Create new ConnectionMessage for target MediaAccount
        const newMessage = {
            mediaAccountId: targetMediaAccountId,
            name: `${sourceMessage.name} (Test Copy)`,
            messageText: sourceMessage.messageText,
            wordCount: sourceMessage.wordCount
        };
        
        const newMessageResult = await createRecord('connectionmessage', newMessage, logger);
        const createdMessage = newMessageResult.data[0];
        logger.info(`Created new connection message: ${createdMessage.id}`);
        
        // 6. Create a single scheduled join entry (invite sequences continue until completed)
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        
        const newJoin = {
            mediaAccountId: targetMediaAccountId,
            peopleSearchId: createdPeopleSearch.id,
            connectionMessageId: createdMessage.id,
            scheduledDate: today.toISOString(),
            isActive: true,
            isCompleted: false
        };
        
        const joinResult = await createRecord('cpeoplesearch_connectionmessage', newJoin, logger);
        logger.info(`Created join record for ${today.toDateString()}`);
        logger.info('Invite sequence will continue until completed by worker');
        
        return {
            peopleSearch: createdPeopleSearch,
            connectionMessage: createdMessage,
            joinRecord: joinResult.data[0]
        };
    } catch (error) {
        logger.error('Failed to seed invite sequence:', error);
        throw error;
    }
}

/**
 * Master function to seed all test data
 * Creates MediaAccount and seeds both posts and invites
 * @param {string} sourceCPeopleSearchConnectionMessageId - Optional source invite sequence to clone
 * @param {Date} startDate - Optional start date for test simulations (defaults to today)
 */
async function seedFullTestData(sourceCPeopleSearchConnectionMessageId = null, startDate = null) {
    try {
        logger.info('========================================');
        logger.info('Starting full 4-week test data seeding');
        logger.info('========================================');
        
        // 1. Create test MediaAccount with dependencies
        const { user, workspace, mediaAccount } = await createTestMediaAccount();
        
        logger.info('\n--- Test Account Created ---');
        logger.info(`User ID: ${user.id}`);
        logger.info(`Workspace ID: ${workspace.id}`);
        logger.info(`MediaAccount ID: ${mediaAccount.id}`);
        logger.info(`Provider ID: ${mediaAccount.providerId}`);
        
        // 2. Seed scheduled posts
        logger.info('\n--- Seeding Scheduled Posts ---');
        const posts = await seedScheduledPosts(mediaAccount.id, workspace.id, startDate);
        logger.info(`Created ${posts.length} scheduled posts`);
        
        // 3. Seed invite sequences (if source provided)
        let inviteData = null;
        if (sourceCPeopleSearchConnectionMessageId) {
            logger.info('\n--- Seeding Invite Sequences ---');
            inviteData = await seedInviteSequence(
                mediaAccount.id,
                sourceCPeopleSearchConnectionMessageId
            );
            logger.info('Created invite sequence (will run until completed)');
        } else {
            logger.info('\n--- Skipping Invite Sequences ---');
            logger.info('No source CPeopleSearchConnectionMessage ID provided');
        }
        
        logger.info('\n========================================');
        logger.info('Test data seeding completed successfully!');
        logger.info('========================================');
        
        return {
            user,
            workspace,
            mediaAccount,
            posts,
            inviteData
        };
    } catch (error) {
        logger.error('Failed to seed full test data:', error);
        throw error;
    }
}

/**
 * Delete scheduled posts and related files for a MediaAccount
 */
async function unseedScheduledPosts(mediaAccountId) {
    try {
        logger.info(`Deleting scheduled posts for MediaAccount: ${mediaAccountId}`);
        
        // 1. Get all scheduled posts for this MediaAccount
        const postsResult = await readRecord('scheduled_posts', { mediaAccountId }, logger);
        
        if (!postsResult.data || postsResult.data.length === 0) {
            logger.info('No scheduled posts found to delete');
            return { deletedPosts: 0, deletedFiles: 0, deletedS3Files: 0 };
        }
        
        const posts = postsResult.data;
        const postIds = posts.map(p => p.id);
        
        logger.info(`Found ${posts.length} scheduled posts to delete`);
        
        // 2. Get all post_files entries for these posts
        const postFilesResult = await readRecord('post_files', { postId: postIds }, logger);
        const postFiles = postFilesResult.data || [];
        
        logger.info(`Found ${postFiles.length} post_files entries`);
        
        // 3. Get file records to find S3 locations
        if (postFiles.length > 0) {
            const fileIds = postFiles.map(pf => pf.fileId);
            const filesResult = await readRecord('account_files', { id: fileIds }, logger);
            const files = filesResult.data || [];
            
            // 4. Delete S3 files
            const { deleteMultipleFilesFromS3 } = require('../../../utilities/aws/s3_bucket/s3BucketCRUD');
            const s3Locations = files.map(f => f.s3Location);
            
            if (s3Locations.length > 0) {
                logger.info(`Deleting ${s3Locations.length} files from S3...`);
                await deleteMultipleFilesFromS3(s3Locations);
            }
            
            // 5. Delete file records
            await deleteManyRecords('account_files', { id: fileIds }, logger);
            logger.info(`Deleted ${files.length} file records`);
            
            // 6. Delete post_files join records
            await deleteManyRecords('post_files', { postId: postIds }, logger);
            logger.info(`Deleted ${postFiles.length} post_files entries`);
        }
        
        // 7. Delete scheduled_posts
        const deletedPostsResult = await deleteManyRecords('scheduled_posts', { id: postIds }, logger);
        logger.info(`Deleted ${deletedPostsResult.rowCount} scheduled posts`);
        
        return {
            deletedPosts: deletedPostsResult.rowCount,
            deletedFiles: postFiles.length,
            deletedS3Files: postFiles.length
        };
    } catch (error) {
        logger.error('Failed to unseed scheduled posts:', error);
        throw error;
    }
}

/**
 * Delete invite sequences for a MediaAccount
 */
async function unseedInviteSequence(mediaAccountId) {
    try {
        logger.info(`Deleting invite sequences for MediaAccount: ${mediaAccountId}`);
        
        // 1. Delete cpeoplesearch_connectionmessage join records
        const joinResult = await deleteManyRecords('cpeoplesearch_connectionmessage', { mediaAccountId: [mediaAccountId] }, logger);
        logger.info(`Deleted ${joinResult.rowCount} join records`);
        
        // 2. Delete cpeoplesearch records
        const peopleSearchResult = await deleteManyRecords('cpeoplesearch', { mediaAccountId: [mediaAccountId] }, logger);
        logger.info(`Deleted ${peopleSearchResult.rowCount} people search records`);
        
        // 3. Delete connectionmessage records
        const messageResult = await deleteManyRecords('connectionmessage', { mediaAccountId: [mediaAccountId] }, logger);
        logger.info(`Deleted ${messageResult.rowCount} connection message records`);
        
        return {
            deletedJoins: joinResult.rowCount,
            deletedPeopleSearches: peopleSearchResult.rowCount,
            deletedMessages: messageResult.rowCount
        };
    } catch (error) {
        logger.error('Failed to unseed invite sequence:', error);
        throw error;
    }
}

/**
 * Delete a test MediaAccount and all its dependencies
 */
async function unseedTestMediaAccount(mediaAccountId) {
    try {
        logger.info(`Deleting test MediaAccount: ${mediaAccountId}`);
        
        // Get the MediaAccount to find workspace and user
        const mediaAccountResult = await readRecord('MediaAccount', { id: mediaAccountId }, logger);
        
        if (!mediaAccountResult.data || mediaAccountResult.data.length === 0) {
            throw new Error(`MediaAccount not found: ${mediaAccountId}`);
        }
        
        const mediaAccount = mediaAccountResult.data[0];
        const workspaceId = mediaAccount.workspaceId;
        
        // Get workspace to find organization and user
        const workspaceResult = await readRecord('Workspace', { id: workspaceId }, logger);
        const workspace = workspaceResult.data[0];
        const orgId = workspace.organizationId;
        // Find the owner of the organization
        const ownerQuery = { text: `SELECT "userId" FROM "OrganizationMember" WHERE "organizationId" = $1 AND role = 'owner' LIMIT 1`, values: [orgId] };
        const ownerResult = await rawQuery(ownerQuery, logger);
        const userId = ownerResult.data[0]?.userId;
        
        // 1. Delete API limits
        const apiLimitsResult = await deleteManyRecords('ApiLimitsAndUsage', { mediaAccountId: [mediaAccountId] }, logger);
        logger.info(`Deleted ${apiLimitsResult.rowCount} API limit records`);
        
        // 2. Delete MediaAccount
        const mediaAccountDeleteResult = await deleteManyRecords('MediaAccount', { id: [mediaAccountId] }, logger);
        logger.info(`Deleted MediaAccount: ${mediaAccountId}`);
        
        // 3. Delete Workspace
        const workspaceDeleteResult = await deleteManyRecords('Workspace', { id: [workspaceId] }, logger);
        logger.info(`Deleted Workspace: ${workspaceId}`);
        
        // 4. Delete User
        const userDeleteResult = await deleteManyRecords('User', { id: [userId] }, logger);
        logger.info(`Deleted User: ${userId}`);
        
        return {
            deletedApiLimits: apiLimitsResult.rowCount,
            deletedMediaAccount: mediaAccountDeleteResult.rowCount,
            deletedWorkspace: workspaceDeleteResult.rowCount,
            deletedUser: userDeleteResult.rowCount
        };
    } catch (error) {
        logger.error('Failed to unseed test MediaAccount:', error);
        throw error;
    }
}

/**
 * Master function to delete all test data
 * Removes posts, invites, MediaAccount, workspace, and user
 */
async function unseedFullTestData(mediaAccountId) {
    try {
        logger.info('========================================');
        logger.info('Starting full test data cleanup');
        logger.info('========================================');
        
        // 1. Delete scheduled posts
        logger.info('\n--- Deleting Scheduled Posts ---');
        const postsResult = await unseedScheduledPosts(mediaAccountId);
        logger.info(`Deleted ${postsResult.deletedPosts} posts, ${postsResult.deletedFiles} files`);
        
        // 2. Delete invite sequences
        logger.info('\n--- Deleting Invite Sequences ---');
        const inviteResult = await unseedInviteSequence(mediaAccountId);
        logger.info(`Deleted ${inviteResult.deletedJoins} joins, ${inviteResult.deletedPeopleSearches} searches, ${inviteResult.deletedMessages} messages`);
        
        // 3. Delete MediaAccount and dependencies
        logger.info('\n--- Deleting MediaAccount and Dependencies ---');
        const accountResult = await unseedTestMediaAccount(mediaAccountId);
        logger.info(`Deleted MediaAccount, Workspace, and User`);
        
        logger.info('\n========================================');
        logger.info('Test data cleanup completed successfully!');
        logger.info('========================================');
        
        return {
            posts: postsResult,
            invites: inviteResult,
            account: accountResult
        };
    } catch (error) {
        logger.error('Failed to unseed full test data:', error);
        throw error;
    }
}

/**
 * Find and clean up orphaned test data from incomplete test runs
 * Identifies test accounts by pattern matching email addresses and names
 * Batches operations to stay under circuit breaker threshold (5 failures)
 */
async function cleanupOrphanedTestData() {
    try {
        logger.info('========================================');
        logger.info('Starting orphaned test data cleanup');
        logger.info('========================================');
        
        const results = {
            users: [],
            workspaces: [],
            mediaAccounts: [],
            posts: { count: 0, s3Files: 0 },
            invites: { searches: 0, messages: 0, joins: 0 },
            apiLimits: 0,
            errors: []
        };
        
        // Helper function to add delay between operations
        const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));
        
        // Helper to do a successful read operation to reset circuit breaker failure count
        const resetCircuitBreakerCount = async () => {
            try {
                await rawQuery({ text: 'SELECT 1', values: [] }, logger);
                await delay(100);
            } catch (err) {
                logger.warn('Failed to reset circuit breaker count:', err);
            }
        };
        
        // 1. Find all test users (by email pattern)
        const testUsersQuery = {
            text: `SELECT * FROM "User" WHERE email LIKE '%@mimosa-test.local'`,
            values: []
        };
        const testUsersResult = await rawQuery(testUsersQuery, logger);
        logger.info(`Found ${testUsersResult.rowCount} test users`);
        
        if (testUsersResult.rowCount === 0) {
            logger.info('No orphaned test data found');
            return results;
        }
        
        const testUserIds = testUsersResult.data.map(u => u.id);
        results.users = testUsersResult.data;
        
        // 2. Find all workspaces for test users via org membership
        const workspacesQuery = {
            text: `SELECT w.* FROM "Workspace" w
                   INNER JOIN "OrganizationMember" om ON om."organizationId" = w."organizationId"
                   WHERE om."userId" = ANY($1)`,
            values: [testUserIds]
        };
        const workspacesResult = await rawQuery(workspacesQuery, logger);
        logger.info(`Found ${workspacesResult.rowCount} test workspaces`);
        
        if (workspacesResult.rowCount === 0) {
            // Just delete the users if they have no workspaces in batches of 3
            const BATCH_SIZE = 3;
            for (let i = 0; i < testUsersResult.data.length; i += BATCH_SIZE) {
                const batch = testUsersResult.data.slice(i, i + BATCH_SIZE);
                
                for (const user of batch) {
                    try {
                        await deleteManyRecords('User', { id: [user.id] }, logger);
                        logger.info(`Deleted orphaned user: ${user.email}`);
                        await delay(500);
                    } catch (err) {
                        logger.error(`Failed to delete user ${user.id}:`, err);
                        results.errors.push({ type: 'user', id: user.id, error: err.message });
                        await delay(1000);
                    }
                }
                
                // Reset circuit breaker after each batch
                if (i + BATCH_SIZE < testUsersResult.data.length) {
                    await resetCircuitBreakerCount();
                    await delay(2000);
                }
            }
            return results;
        }
        
        const workspaceIds = workspacesResult.data.map(w => w.id);
        results.workspaces = workspacesResult.data;
        
        // 3. Find all MediaAccounts for these workspaces
        const mediaAccountsQuery = {
            text: `SELECT * FROM "MediaAccount" WHERE "workspaceId" = ANY($1)`,
            values: [workspaceIds]
        };
        const mediaAccountsResult = await rawQuery(mediaAccountsQuery, logger);
        logger.info(`Found ${mediaAccountsResult.rowCount} test media accounts`);
        results.mediaAccounts = mediaAccountsResult.data;
        
        // 4. Clean up MediaAccounts in batches of 3 to stay under circuit breaker threshold
        const BATCH_SIZE = 3;
        for (let i = 0; i < mediaAccountsResult.data.length; i += BATCH_SIZE) {
            const batch = mediaAccountsResult.data.slice(i, Math.min(i + BATCH_SIZE, mediaAccountsResult.data.length));
            logger.info(`\n--- Processing MediaAccount batch ${Math.floor(i / BATCH_SIZE) + 1}/${Math.ceil(mediaAccountsResult.data.length / BATCH_SIZE)} (${batch.length} accounts) ---`);
            
            for (const mediaAccount of batch) {
                try {
                    // Clean up posts and files
                    const postsCleanup = await unseedScheduledPosts(mediaAccount.id);
                    results.posts.count += postsCleanup.deletedPosts;
                    results.posts.s3Files += postsCleanup.deletedS3Files;
                    logger.info(`[${mediaAccount.id}] Deleted ${postsCleanup.deletedPosts} posts, ${postsCleanup.deletedS3Files} S3 files`);
                    await delay(500);
                    
                    // Clean up invites
                    const invitesCleanup = await unseedInviteSequence(mediaAccount.id);
                    results.invites.searches += invitesCleanup.deletedPeopleSearches;
                    results.invites.messages += invitesCleanup.deletedMessages;
                    results.invites.joins += invitesCleanup.deletedJoins;
                    logger.info(`[${mediaAccount.id}] Deleted ${invitesCleanup.deletedPeopleSearches} searches, ${invitesCleanup.deletedMessages} messages, ${invitesCleanup.deletedJoins} joins`);
                    await delay(500);
                    
                    // Delete API limits
                    const apiLimitsResult = await deleteManyRecords('ApiLimitsAndUsage', { mediaAccountId: [mediaAccount.id] }, logger);
                    results.apiLimits += apiLimitsResult.rowCount;
                    logger.info(`[${mediaAccount.id}] Deleted ${apiLimitsResult.rowCount} API limit records`);
                    await delay(500);
                    
                    // Delete MediaAccount
                    await deleteManyRecords('MediaAccount', { id: [mediaAccount.id] }, logger);
                    logger.info(`[${mediaAccount.id}] Deleted MediaAccount`);
                    await delay(1000);
                    
                } catch (err) {
                    logger.error(`Failed to cleanup MediaAccount ${mediaAccount.id}:`, err);
                    results.errors.push({ type: 'mediaAccount', id: mediaAccount.id, error: err.message });
                    await delay(2000);
                }
            }
            
            // After each batch, do a successful query to reset circuit breaker failure count
            if (i + BATCH_SIZE < mediaAccountsResult.data.length) {
                logger.info('Resetting circuit breaker between batches...');
                await resetCircuitBreakerCount();
                await delay(3000); // Wait 3s between batches
            }
        }
        
        await delay(3000);
        
        // 5. Delete workspaces in batches of 3
        logger.info('\n--- Deleting Workspaces ---');
        for (let i = 0; i < workspacesResult.data.length; i += BATCH_SIZE) {
            const batch = workspacesResult.data.slice(i, Math.min(i + BATCH_SIZE, workspacesResult.data.length));
            
            for (const workspace of batch) {
                try {
                    await deleteManyRecords('Workspace', { id: [workspace.id] }, logger);
                    logger.info(`Deleted Workspace: ${workspace.id}`);
                    await delay(500);
                } catch (err) {
                    logger.error(`Failed to delete workspace ${workspace.id}:`, err);
                    results.errors.push({ type: 'workspace', id: workspace.id, error: err.message });
                    await delay(1000);
                }
            }
            
            // Reset circuit breaker between batches
            if (i + BATCH_SIZE < workspacesResult.data.length) {
                await resetCircuitBreakerCount();
                await delay(2000);
            }
        }
        
        await delay(3000);
        
        // 6. Delete users in batches of 3
        logger.info('\n--- Deleting Users ---');
        for (let i = 0; i < testUsersResult.data.length; i += BATCH_SIZE) {
            const batch = testUsersResult.data.slice(i, Math.min(i + BATCH_SIZE, testUsersResult.data.length));
            
            for (const user of batch) {
                try {
                    await deleteManyRecords('User', { id: [user.id] }, logger);
                    logger.info(`Deleted User: ${user.email}`);
                    await delay(500);
                } catch (err) {
                    logger.error(`Failed to delete user ${user.id}:`, err);
                    results.errors.push({ type: 'user', id: user.id, error: err.message });
                    await delay(1000);
                }
            }
            
            // Reset circuit breaker between batches
            if (i + BATCH_SIZE < testUsersResult.data.length) {
                await resetCircuitBreakerCount();
                await delay(2000);
            }
        }
        
        logger.info('\n========================================');
        logger.info('Orphaned test data cleanup completed!');
        logger.info('========================================');
        logger.info(`Summary:
- Users: ${results.users.length}
- Workspaces: ${results.workspaces.length}
- MediaAccounts: ${results.mediaAccounts.length}
- Posts: ${results.posts.count}
- S3 Files: ${results.posts.s3Files}
- People Searches: ${results.invites.searches}
- Connection Messages: ${results.invites.messages}
- Join Records: ${results.invites.joins}
- API Limits: ${results.apiLimits}
- Errors: ${results.errors.length}`);
        
        return results;
        
    } catch (error) {
        logger.error('Failed to cleanup orphaned test data:', error);
        throw error;
    }
}

/**
 * List all orphaned test data without deleting
 * Useful for auditing before cleanup
 */
async function listOrphanedTestData() {
    try {
        logger.info('========================================');
        logger.info('Listing orphaned test data');
        logger.info('========================================');
        
        // Find all test users
        const testUsersQuery = {
            text: `SELECT id, email, name, "createdAt" FROM "User" WHERE email LIKE '%@mimosa-test.local' ORDER BY "createdAt" DESC`,
            values: []
        };
        const testUsersResult = await rawQuery(testUsersQuery, logger);
        
        if (testUsersResult.rowCount === 0) {
            logger.info('No orphaned test data found');
            return { users: [], workspaces: [], mediaAccounts: [], summary: { total: 0 } };
        }
        
        const testUserIds = testUsersResult.data.map(u => u.id);
        
        // Find workspaces
        const workspacesQuery = {
            text: `SELECT w.id, w."organizationId", w.name, w."createdAt" FROM "Workspace" w
                   INNER JOIN "OrganizationMember" om ON om."organizationId" = w."organizationId"
                   WHERE om."userId" = ANY($1) ORDER BY w."createdAt" DESC`,
            values: [testUserIds]
        };
        const workspacesResult = await rawQuery(workspacesQuery, logger);
        
        const workspaceIds = workspacesResult.data.map(w => w.id);
        
        // Find MediaAccounts
        let mediaAccountsResult = { data: [], rowCount: 0 };
        if (workspaceIds.length > 0) {
            const mediaAccountsQuery = {
                text: `SELECT id, "workspaceId", "providerId", name, "subscriptionStatus", "createdAt" FROM "MediaAccount" WHERE "workspaceId" = ANY($1) ORDER BY "createdAt" DESC`,
                values: [workspaceIds]
            };
            mediaAccountsResult = await rawQuery(mediaAccountsQuery, logger);
        }
        
        // Get counts for related data
        const mediaAccountIds = mediaAccountsResult.data.map(ma => ma.id);
        let postCount = 0, inviteCount = 0, apiLimitCount = 0;
        
        if (mediaAccountIds.length > 0) {
            const postsQuery = {
                text: `SELECT COUNT(*) as count FROM scheduled_posts WHERE "mediaAccountId" = ANY($1)`,
                values: [mediaAccountIds]
            };
            const postsResult = await rawQuery(postsQuery, logger);
            postCount = parseInt(postsResult.data[0].count);
            
            const invitesQuery = {
                text: `SELECT COUNT(*) as count FROM cpeoplesearch_connectionmessage WHERE "mediaAccountId" = ANY($1)`,
                values: [mediaAccountIds]
            };
            const invitesResult = await rawQuery(invitesQuery, logger);
            inviteCount = parseInt(invitesResult.data[0].count);
            
            const apiLimitsQuery = {
                text: `SELECT COUNT(*) as count FROM "ApiLimitsAndUsage" WHERE "mediaAccountId" = ANY($1)`,
                values: [mediaAccountIds]
            };
            const apiLimitsResult = await rawQuery(apiLimitsQuery, logger);
            apiLimitCount = parseInt(apiLimitsResult.data[0].count);
        }
        
        const result = {
            users: testUsersResult.data,
            workspaces: workspacesResult.data,
            mediaAccounts: mediaAccountsResult.data,
            summary: {
                users: testUsersResult.rowCount,
                workspaces: workspacesResult.rowCount,
                mediaAccounts: mediaAccountsResult.rowCount,
                posts: postCount,
                invites: inviteCount,
                apiLimits: apiLimitCount,
                total: testUsersResult.rowCount + workspacesResult.rowCount + mediaAccountsResult.rowCount + postCount + inviteCount + apiLimitCount
            }
        };
        
        logger.info('\n========================================');
        logger.info('Orphaned Test Data Summary:');
        logger.info('========================================');
        logger.info(`Users: ${result.summary.users}`);
        logger.info(`Workspaces: ${result.summary.workspaces}`);
        logger.info(`MediaAccounts: ${result.summary.mediaAccounts}`);
        logger.info(`Posts: ${result.summary.posts}`);
        logger.info(`Invites: ${result.summary.invites}`);
        logger.info(`API Limits: ${result.summary.apiLimits}`);
        logger.info(`Total Records: ${result.summary.total}`);
        
        return result;
        
    } catch (error) {
        logger.error('Failed to list orphaned test data:', error);
        throw error;
    }
}

module.exports = {
    createTestMediaAccount,
    seedScheduledPosts,
    seedInviteSequence,
    seedFullTestData,
    // Unseed functions
    unseedScheduledPosts,
    unseedInviteSequence,
    unseedTestMediaAccount,
    unseedFullTestData,
    // Cleanup functions
    cleanupOrphanedTestData,
    listOrphanedTestData,
    // Helper functions
    getNextSunday,
    isWeekday
};
