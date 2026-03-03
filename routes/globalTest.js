const config = require('@config');
const express = require('express');
const router = express.Router();
const { v4: uuidv4 } = require('uuid');
const {createRecord, readRecord, deleteManyRecords, updateRecord, rawQuery} = require('../utilities/database/postgres/queries/CorePgCRUD');
const busboy = require('busboy');
const { Upload } = require('@aws-sdk/lib-storage');
const {deleteMultipleFilesFromS3} = require('../utilities/aws/s3_bucket/s3BucketCRUD');
const {s3} = require('../utilities/aws/s3_bucket/s3Client');
// Lazy load to avoid circular dependency
let getManager;
const { AppLogger } = require('../utilities/winston/winston');
const {calculateScheduleDates} = require('./globalTestUtilities/seedUtilities/dateHelpers');
const {seedFullTestData, unseedFullTestData, cleanupOrphanedTestData, listOrphanedTestData} = require('./globalTestUtilities/seedUtilities/seedDb');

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

const logger = new AppLogger({...config.winston, logDir: `${config.winston.logDir}/app/test-routes`});

//path to store test state
const fs = require('fs');
const path = require('path');
const STATE_FILE = path.resolve(__dirname, 'test-state.json');

// Track cleanup jobs
const cleanupJobs = new Map();



// Initialize or load test state
function loadState() {
    if (fs.existsSync(STATE_FILE)) {
        return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    }
    return {
        startDate: new Date().toISOString().split('T')[0],
        currentDay: 0,
        logs: [],
        stats: {
            totalTasks: 0,
            postsCreated: 0,
            invitesSent: 0,
            dailyResets: 0,
            weeklyResets: 0,
            apiLimitHits: 0
        }
    };
}

function saveState(state) {
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

function runDay(dayNumber){
    const state = loadState();
    
    if (dayNumber !== state.currentDay + 1) {
        console.error(`❌ Expected day ${state.currentDay + 1}, got ${dayNumber}`);
        console.error(`   Run days in sequence starting from day 1`);
        process.exit(1);
    }

    console.log('\n' + '='.repeat(80));
    console.log(`📅 DAY ${dayNumber} OF 28-DAY TEST`);
    console.log('='.repeat(80) + '\n');
    
    const testDate = new Date(state.startDate);
    testDate.setDate(testDate.getDate() + dayNumber - 1);
    console.log(`Test Date: ${testDate.toDateString()}\n`);
}

const activeTests = new Set();

// Cleanup function to remove test from active set
function cleanupGlobalTest() {
    activeTests.delete('global');
    logger.info('Global test cleaned up from active tests');
}

router.post('/', async (req, res) => {

    
    const apiKey = req.headers['x-api-key'] || req.headers['x-admin-key'];
  if (!apiKey || apiKey !== process.env.ADMIN_API_KEY) {
    logger.warn('Unauthorized attempt to test workers', {
      ip: req.ip,
      userAgent: req.get('User-Agent')
    });
    return res.status(401).json({ 
      success: false, 
      error: 'Unauthorized - Invalid API key' 
    });
  }
    try {

        const testId = `test-${Date.now()}`;
    
        if(activeTests.has('global')) {
            return res.status(409).json({error: 'Test already running'});
        }
        activeTests.add('global');


        const { sourceCPeopleSearchConnectionMessageId } = req.body;
        
        logger.info('Creating full test environment');
        
        // Lazy load getManager to avoid circular dependency
        if (!getManager) {
            getManager = require('../socket/ioServer').getManager;
        }
        let manager = getManager();

        // Use a consistent start date for test simulations
        const testStartDate = new Date();
        testStartDate.setHours(0, 0, 0, 0);
        
        const result = await seedFullTestData(sourceCPeopleSearchConnectionMessageId, testStartDate);

        logger.info(`results from seedFullTestData: ${JSON.stringify(result)}`);


        //run worker over course of week to process invites/posts
        let { totalDays } = calculateScheduleDates(testStartDate)

        const { pool } = require('../utilities/database/postgres/pool');
        const getAccount = await pool.query('SELECT * FROM "MediaAccount" WHERE "id" = $1', [`${result.mediaAccount.id}`]);

        const clientAccount = { rows: getAccount.rows };
        
        let testPromise = manager.globalWorkerTest(totalDays, clientAccount.rows[0], testStartDate)
        
        
        
        res.status(201).json({
            success: true,
            message: 'Full test environment created successfully',
            data: {
                user: {
                    id: result.user.id,
                    email: result.user.email
                },
                workspace: {
                    id: result.workspace.id,
                    name: result.workspace.name
                },
                mediaAccount: {
                    id: result.mediaAccount.id,
                    providerId: result.mediaAccount.providerId,
                    name: result.mediaAccount.name
                },
                posts: {
                    count: result.posts.length,
                    dateRange: result.posts.length > 0 ? {
                        first: result.posts[0].post.postDate,
                        last: result.posts[result.posts.length - 1].post.postDate
                    } : null
                },
                invites: result.inviteData ? {
                    peopleSearchId: result.inviteData.peopleSearch.id,
                    connectionMessageId: result.inviteData.connectionMessage.id,
                    joinRecordId: result.inviteData.joinRecord.id,
                    note: 'Sequence will run continuously until completed'
                } : null
            }
        });
    } catch (error) {
        logger.error('Failed to create full test environment:', error);
        cleanupGlobalTest();
        res.status(500).json({
            success: false,
            error: 'Failed to create full test environment',
            details: error.message
        });
    }
});

router.delete('/', async (req, res) => {
    const apiKey = req.headers['x-api-key'] || req.headers['x-admin-key'];
    if (!apiKey || apiKey !== process.env.ADMIN_API_KEY) {
        logger.warn('Unauthorized attempt to delete test data', {
            ip: req.ip,
            userAgent: req.get('User-Agent')
        });
        return res.status(401).json({ 
            success: false, 
            error: 'Unauthorized - Invalid API key' 
        });
    }
    
    try {
        const { mediaAccountId } = req.body;
        
        if (!mediaAccountId) {
            return res.status(400).json({
                success: false,
                error: 'mediaAccountId is required'
            });
        }
        
        logger.info('Deleting full test environment', { mediaAccountId });
        
        const result = await unseedFullTestData(mediaAccountId);
        
        logger.info('Test environment deleted successfully', { result });
        
        res.status(200).json({
            success: true,
            message: 'Full test environment deleted successfully',
            data: {
                posts: {
                    deletedPosts: result.posts.deletedPosts,
                    deletedFiles: result.posts.deletedFiles,
                    deletedS3Files: result.posts.deletedS3Files
                },
                invites: {
                    deletedJoins: result.invites.deletedJoins,
                    deletedPeopleSearches: result.invites.deletedPeopleSearches,
                    deletedMessages: result.invites.deletedMessages
                },
                account: {
                    deletedApiLimits: result.account.deletedApiLimits,
                    deletedMediaAccount: result.account.deletedMediaAccount,
                    deletedWorkspace: result.account.deletedWorkspace,
                    deletedUser: result.account.deletedUser
                }
            }
        });
    } catch (error) {
        logger.error('Failed to delete full test environment:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to delete full test environment',
            details: error.message
        });
    }
});

// GET route to list orphaned test data
router.get('/orphaned', async (req, res) => {
    const apiKey = req.headers['x-api-key'] || req.headers['x-admin-key'];
    if (!apiKey || apiKey !== process.env.ADMIN_API_KEY) {
        logger.warn('Unauthorized attempt to list orphaned test data', {
            ip: req.ip,
            userAgent: req.get('User-Agent')
        });
        return res.status(401).json({ 
            success: false, 
            error: 'Unauthorized - Invalid API key' 
        });
    }
    
    try {
        logger.info('Listing orphaned test data');
        
        const result = await listOrphanedTestData();
        
        res.status(200).json({
            success: true,
            message: 'Orphaned test data listed successfully',
            data: result
        });
    } catch (error) {
        logger.error('Failed to list orphaned test data:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to list orphaned test data',
            details: error.message
        });
    }
});

// GET route to check cleanup job status
router.get('/orphaned/status/:jobId', async (req, res) => {
    const apiKey = req.headers['x-api-key'] || req.headers['x-admin-key'];
    if (!apiKey || apiKey !== process.env.ADMIN_API_KEY) {
        return res.status(401).json({ 
            success: false, 
            error: 'Unauthorized - Invalid API key' 
        });
    }
    
    const job = cleanupJobs.get(req.params.jobId);
    if (!job) {
        return res.status(404).json({
            success: false,
            error: 'Cleanup job not found'
        });
    }
    
    res.status(200).json({
        success: true,
        job
    });
});

// DELETE route to cleanup orphaned test data (async)
router.delete('/orphaned', async (req, res) => {
    const apiKey = req.headers['x-api-key'] || req.headers['x-admin-key'];
    if (!apiKey || apiKey !== process.env.ADMIN_API_KEY) {
        logger.warn('Unauthorized attempt to cleanup orphaned test data', {
            ip: req.ip,
            userAgent: req.get('User-Agent')
        });
        return res.status(401).json({ 
            success: false, 
            error: 'Unauthorized - Invalid API key' 
        });
    }
    
    // Create job ID
    const jobId = require('crypto').randomUUID();
    const job = {
        id: jobId,
        status: 'running',
        startedAt: new Date().toISOString(),
        progress: {
            stage: 'initializing',
            processed: 0,
            total: 0
        }
    };
    
    cleanupJobs.set(jobId, job);
    
    // Return immediately with job ID
    res.status(202).json({
        success: true,
        message: 'Cleanup job started',
        jobId,
        statusUrl: `/api/globalTest/orphaned/status/${jobId}`
    });
    
    // Run cleanup in background
    (async () => {
        try {
            logger.info(`[Job ${jobId}] Starting cleanup`);
            job.progress.stage = 'cleaning';
            
            const result = await cleanupOrphanedTestData();
            
            job.status = 'completed';
            job.completedAt = new Date().toISOString();
            job.result = {
                summary: {
                    usersDeleted: result.users.length,
                    workspacesDeleted: result.workspaces.length,
                    mediaAccountsDeleted: result.mediaAccounts.length,
                    postsDeleted: result.posts.count,
                    s3FilesDeleted: result.posts.s3Files,
                    peopleSearchesDeleted: result.invites.searches,
                    connectionMessagesDeleted: result.invites.messages,
                    joinRecordsDeleted: result.invites.joins,
                    apiLimitsDeleted: result.apiLimits,
                    errorsEncountered: result.errors.length
                },
                errors: result.errors,
                deletedUsers: result.users.map(u => ({ id: u.id, email: u.email })),
                deletedMediaAccounts: result.mediaAccounts.map(ma => ({ id: ma.id, providerId: ma.providerId, name: ma.name }))
            };
            
            logger.info(`[Job ${jobId}] Cleanup complete`, { result: job.result });
            
            // Remove job after 5 minutes
            setTimeout(() => cleanupJobs.delete(jobId), 5 * 60 * 1000);
            
        } catch (error) {
            logger.error(`[Job ${jobId}] Cleanup failed:`, error);
            job.status = 'failed';
            job.completedAt = new Date().toISOString();
            job.error = {
                message: error.message,
                stack: error.stack
            };
            
            // Remove job after 5 minutes
            setTimeout(() => cleanupJobs.delete(jobId), 5 * 60 * 1000);
        }
    })();
});

// Admin endpoint to cleanup orphaned test workers
router.post('/cleanup-orphaned-workers', async (req, res) => {
    const apiKey = req.headers['x-api-key'] || req.headers['x-admin-key'];
    if (!apiKey || apiKey !== process.env.ADMIN_API_KEY) {
        logger.warn('Unauthorized attempt to cleanup orphaned workers', {
            ip: req.ip,
            userAgent: req.get('User-Agent')
        });
        return res.status(401).json({ 
            success: false, 
            error: 'Unauthorized - Invalid API key' 
        });
    }

    try {
        // Lazy load getManager to avoid circular dependency
        if (!getManager) {
            getManager = require('../socket/ioServer').getManager;
        }
        const manager = getManager();

        if (!manager) {
            return res.status(503).json({
                success: false,
                error: 'WorkerManager not initialized'
            });
        }

        logger.info('Manual cleanup of orphaned test workers requested');
        const result = await manager.cleanupOrphanedTestWorkers();

        res.status(200).json({
            success: true,
            message: 'Orphaned test worker cleanup complete',
            data: result
        });
    } catch (error) {
        logger.error('Failed to cleanup orphaned test workers:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to cleanup orphaned test workers',
            details: error.message
        });
    }
});

module.exports = router;
router.cleanupGlobalTest = cleanupGlobalTest;
