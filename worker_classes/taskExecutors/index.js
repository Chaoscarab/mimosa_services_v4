/**
 * Task Executors Index - Maps task types to their execution modules
 * Each executor must export: { execute(task, processor) }
 */

const linkedinSearchId = require('./linkedinSearchId');
const snPeopleSearch = require('./snPeopleSearch');
const inviteTest = require('./inviteTest');
const connectionRequest = require('./connectionRequest');
const previewConnectionRequest = require('./previewConnectionRequest');
const linkedinCreatePost = require('./linkedinCreatePost');
const linkedinInviteClassic = require('./linkedinInviteClassic');
const linkedinInviteClassicLLM = require('./linkedinInviteClassicLLM');
const linkedinInviteSalesNavigator = require('./linkedinInviteSalesNavigator');
const startWeekCleanup = require('./startWeekCleanup');
const wakeUp = require('./wakeUp');
const inviteSyncRecent = require('./inviteSyncRecent');
const startDayCleanup = require('./startDayCleanup');
const sleep = require('./sleep');
const testTask = require('./testTask');
const testRunDone = require('./testRunDone');
const generateComment = require('./generateComment');
const inviteCleanup = require('./inviteCleanup');
const cPostSearch = require('./cPostSearch');
const cPeopleSearch = require('./cPeopleSearch');
const cCompanySearch = require('./cCompanySearch');
const postEngagement = require('./postEngagement');
const listCampaign = require('./listCampaign');

/**
 * Task executor registry
 * Maps task type strings to their executor modules
 */
const taskExecutors = {
    'linkedin_search_id': linkedinSearchId,
    'sn_people_search': snPeopleSearch,
    'invite_test': inviteTest,
    'connection_request': connectionRequest,
    'preview_connection_request': previewConnectionRequest,
    'LINKEDIN_CREATE_POST': linkedinCreatePost,
    'LINKEDIN_INVITE_CLASSIC': linkedinInviteClassic,
    'LINKEDIN_INVITE_CLASSIC_LLM': linkedinInviteClassicLLM,
    'LINKEDIN_INVITE_SALES_NAVIGATOR': linkedinInviteSalesNavigator,
    'LINKEDIN_SALES_NAVIGATOR_MESSAGE': linkedinInviteSalesNavigator, // Same executor, different API label
    'LINKEDIN_SALES_NAVIGATOR_MESSAGE_LLM': linkedinInviteSalesNavigator,
    'start_week_cleanup': startWeekCleanup,
    'test_run_done': testRunDone,
    'wake_up': wakeUp,
    'invite_sync_recent': inviteSyncRecent,
    'start_day_cleanup': startDayCleanup,
    'short_sleep': sleep,
    'long_sleep': sleep,
    'test_task': testTask,
    'GENERATE_COMMENT': generateComment,
    'INVITE_CLEANUP': inviteCleanup,
    'c_post_search': cPostSearch,
    'c_people_search': cPeopleSearch,
    'c_company_search': cCompanySearch,
    'post_engagement': postEngagement,
    'post_engagement_task_update': postEngagement,
    'LIST_CAMPAIGN': listCampaign,
    'LIST_CAMPAIGN_COMMENT': listCampaign,
    'LIST_CAMPAIGN_POST_SEARCH': listCampaign,
    'LIST_CAMPAIGN_CONNECTION_REQUEST': listCampaign,
    'list_followup': listCampaign
};

/**
 * Execute a task using the appropriate executor
 * @param {Object} task - The task to execute
 * @param {Object} processor - The worker instance
 * @returns {Promise<void>}
 */
async function executeTask(task, processor) {
    const startTime = Date.now();
    const taskId = task.id || `task-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    
    processor.activeOperations.add({taskId, startTime, type: task.type});

    try {
        processor.logger.debug('Executing task', { taskId, taskType: task.type });
        
        const executor = taskExecutors[task.type];
        
        if (!executor) {
            throw new Error(`Unknown task type: ${task.type}`);
        }

        // Notify UI that task is starting
        if (typeof processor.sendNotification === 'function') {
            processor.sendNotification(`Starting task: ${task.type}`);
        }
        
        await executor.execute(task, processor);
        
        const duration = Date.now() - startTime;
        processor.logger.debug('Task completed', { taskId, taskType: task.type, duration });
        
    } catch (error) {
        const duration = Date.now() - startTime;
        processor.logger.error('Task execution error', {
            taskId,
            taskType: task.type,
            error: error.message,
            stack: error.stack,
            duration
        });
        throw error;
    } finally {
        // Remove from active operations
        for (const op of processor.activeOperations) {
            if (op.taskId === taskId) {
                processor.activeOperations.delete(op);
                break;
            }
        }
    }
}

module.exports = {
    taskExecutors,
    executeTask
};
