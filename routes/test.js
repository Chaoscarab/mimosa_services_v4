/**
 * Test Routes for Database Seeding
 * Provides endpoints to seed test data for 4-week simulations
 */

require('module-alias/register');
const express = require('express');
const router = express.Router();
const {
    createTestMediaAccount,
    seedScheduledPosts,
    seedInviteSequence,
    seedFullTestData
} = require('./globalTestUtilities/seedUtilities/seedDb');
const { AppLogger } = require('../utilities/winston/winston');
const config = require('@config');

const logger = new AppLogger({ ...config.winston, logDir: `${config.winston.logDir}/test-routes` });

// Middleware to ensure these routes are only available in development
const devOnlyMiddleware = (req, res, next) => {
    if (process.env.NODE_ENV === 'production' && !config.dev.allowTestRoutes) {
        logger.warn('Test route access attempted in production', {
            ip: req.ip,
            path: req.path
        });
        return res.status(403).json({
            success: false,
            error: 'Test routes are disabled in production'
        });
    }
    next();
};

//router.use(devOnlyMiddleware);

/**
 * POST /test/seed/media-account
 * Creates a test MediaAccount with User, Workspace, and API limits
 */
router.post('/seed/media-account', async (req, res) => {
    try {
        logger.info('Creating test MediaAccount via API');
        
        const result = await createTestMediaAccount();
        
        res.status(201).json({
            success: true,
            message: 'Test MediaAccount created successfully',
            data: {
                userId: result.user.id,
                workspaceId: result.workspace.id,
                mediaAccountId: result.mediaAccount.id,
                providerId: result.mediaAccount.providerId
            }
        });
    } catch (error) {
        logger.error('Failed to create test MediaAccount:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to create test MediaAccount',
            details: error.message
        });
    }
});

/**
 * POST /test/seed/posts
 * Seeds scheduled posts for the next 30 days + days to Sunday (weekdays only)
 * Body: { mediaAccountId, workspaceId }
 */
router.post('/seed/posts', async (req, res) => {
    try {
        const { mediaAccountId, workspaceId } = req.body;
        
        if (!mediaAccountId || !workspaceId) {
            return res.status(400).json({
                success: false,
                error: 'mediaAccountId and workspaceId are required'
            });
        }
        
        logger.info(`Seeding posts for MediaAccount: ${mediaAccountId}`);
        
        const posts = await seedScheduledPosts(mediaAccountId, workspaceId);
        
        res.status(201).json({
            success: true,
            message: `Successfully seeded ${posts.length} scheduled posts`,
            data: {
                postsCreated: posts.length,
                posts: posts.map(p => ({
                    postId: p.post.id,
                    postDate: p.post.postDate,
                    fileId: p.file.id,
                    fileName: p.file.filename
                }))
            }
        });
    } catch (error) {
        logger.error('Failed to seed posts:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to seed posts',
            details: error.message
        });
    }
});

/**
 * POST /test/seed/invites
 * Copies invite sequence configuration to a new MediaAccount
 * Body: { targetMediaAccountId, sourceCPeopleSearchConnectionMessageId }
 */
router.post('/seed/invites', async (req, res) => {
    try {
        const { targetMediaAccountId, sourceCPeopleSearchConnectionMessageId } = req.body;
        
        if (!targetMediaAccountId || !sourceCPeopleSearchConnectionMessageId) {
            return res.status(400).json({
                success: false,
                error: 'targetMediaAccountId and sourceCPeopleSearchConnectionMessageId are required'
            });
        }
        
        logger.info(`Seeding invites for MediaAccount: ${targetMediaAccountId}`);
        
        const result = await seedInviteSequence(
            targetMediaAccountId,
            sourceCPeopleSearchConnectionMessageId
        );
        
        res.status(201).json({
            success: true,
            message: `Successfully seeded invite sequence`,
            data: {
                peopleSearchId: result.peopleSearch.id,
                peopleSearchName: result.peopleSearch.name,
                connectionMessageId: result.connectionMessage.id,
                connectionMessageName: result.connectionMessage.name,
                joinRecordId: result.joinRecord.id,
                scheduledDate: result.joinRecord.scheduledDate,
                isActive: result.joinRecord.isActive,
                note: 'Sequence will continue until completed by worker'
            }
        });
    } catch (error) {
        logger.error('Failed to seed invites:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to seed invites',
            details: error.message
        });
    }
});

/**
 * POST /test/seed/full
 * Creates complete test environment: MediaAccount + Posts + Invites (optional)
 * Body: { sourceCPeopleSearchConnectionMessageId } (optional)
 */
router.post('/seed/full', async (req, res) => {
    try {
        const { sourceCPeopleSearchConnectionMessageId } = req.body;
        
        logger.info('Creating full test environment');
        
        const result = await seedFullTestData(sourceCPeopleSearchConnectionMessageId);
        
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
        res.status(500).json({
            success: false,
            error: 'Failed to create full test environment',
            details: error.message
        });
    }
});

/**
 * GET /test/seed/info
 * Get information about test data seeding
 */
router.get('/seed/info', (req, res) => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    
    // Calculate days to next Sunday
    const dayOfWeek = today.getDay();
    const daysToSunday = dayOfWeek === 0 ? 7 : 7 - dayOfWeek;
    const totalDays = 30 + daysToSunday;
    
    // Count weekdays
    let weekdayCount = 0;
    for (let i = 0; i < totalDays; i++) {
        const date = new Date(today);
        date.setDate(date.getDate() + i);
        const day = date.getDay();
        if (day >= 1 && day <= 5) weekdayCount++;
    }
    
    res.json({
        success: true,
        info: {
            description: '4-Week Test Data Seeding',
            environment: process.env.NODE_ENV || 'development',
            testRoutesEnabled: process.env.NODE_ENV !== 'production' || config.dev.allowTestRoutes,
            seeding: {
                totalDays: totalDays,
                weekdaysOnly: weekdayCount,
                postsPerAccount: weekdayCount,
                invitesPerAccount: weekdayCount,
                daysToNextSunday: daysToSunday
            },
            endpoints: {
                '/test/seed/media-account': 'POST - Create test MediaAccount with dependencies',
                '/test/seed/posts': 'POST - Seed scheduled posts (requires mediaAccountId, workspaceId)',
                '/test/seed/invites': 'POST - Seed invite sequences (requires targetMediaAccountId, sourceCPeopleSearchConnectionMessageId)',
                '/test/seed/full': 'POST - Create complete test environment (optional: sourceCPeopleSearchConnectionMessageId)'
            }
        }
    });
});

module.exports = router;
