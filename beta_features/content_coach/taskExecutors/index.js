/**
 * Content Coach Task Executors Index
 * 
 * Maps Content Coach task types to their executor modules.
 * Each executor exports: { execute(task, processor) }
 * 
 * These are registered in the main taskExecutors/index.js when
 * the Content Coach beta feature is enabled.
 */

const engagementCampaignExecutor = require('./engagementCampaignExecutor');
const commentOnPostExecutor = require('./commentOnPostExecutor');
const monitorEngagementExecutor = require('./monitorEngagementExecutor');
const followUpConnectionExecutor = require('./followUpConnectionExecutor');

/**
 * Content Coach task executor registry
 * Keys must match the task.type strings used in scheduling
 */
const contentCoachExecutors = {
    'CONTENT_COACH_CAMPAIGN': engagementCampaignExecutor,
    'CONTENT_COACH_COMMENT': commentOnPostExecutor,
    'CONTENT_COACH_MONITOR': monitorEngagementExecutor,
    'CONTENT_COACH_FOLLOW_UP': followUpConnectionExecutor
};

module.exports = { contentCoachExecutors };
