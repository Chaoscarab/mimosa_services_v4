/**
 * Worker Initializer - Handles binding of all worker methods and dependencies
 * This module sets up all the method bindings and dependencies for the ClientWorker
 */

const { apiCleanupMethod } = require('./utilities/methods/apiManagementMethods/apiCleanupMethod');
const { apiSyncMethod } = require('./utilities/methods/apiManagementMethods/apiSyncMethod');
const { notificationSyncMethod } = require('./utilities/methods/notificationManagementMethods/notificationSyncMethod');
const { notificationPullMethod } = require('./utilities/methods/notificationManagementMethods/notificationPullMethod');
const { notificationCleanupMethod } = require('./utilities/methods/notificationManagementMethods/notificationCleanupMethod');
const { getScheduledTasksBeta } = require('./utilities/methods/schedulingMethods/getScheduledTasks');
const { algorithmSchedulerBeta, _scheduleLightWeekend, _computeDailyQuotas, _computeCallsForDay, _computeTimeWindow, _computeTrancheCount, _fillTranches } = require('./utilities/methods/schedulingMethods/algorithmScheduler');
const { getApiMethod } = require('./utilities/methods/apiManagementMethods/apiCrudMethods');
const { getLinkedinSearchId } = require('./utilities/jobHandlers/getLinkedinSearchId');
const { snPeopleSearch } = require('./utilities/jobHandlers/snPeopleSearch');
const { cPostSearch } = require('./utilities/jobHandlers/cPostSearch');
const { cPeopleSearch } = require('./utilities/jobHandlers/cPeopleSearch');
const { cCompanySearch } = require('./utilities/jobHandlers/cCompanySearch');
const { apiLimitReachedCleanup } = require('./utilities/methods/apiLimitReachedCleanup');
const { createLNPost } = require('./utilities/jobHandlers/createLNPost');
const { sendLNInvites } = require('./utilities/jobHandlers/sendLNInvites');
const { sleep } = require('./utilities/methods/coreMethods/sleep');
const { wakeup } = require('./utilities/jobHandlers/wakeup');
const { startWeekCleanup } = require('./utilities/jobHandlers/startWeekCleanup');
const { startDayCleanup } = require('./utilities/jobHandlers/startDayCleanup');
//const { recentInviteSync } = require('./utilities/jobHandlers/recentInviteSync');
const { inviteTest } = require('./utilities/jobHandlers/inviteTest');
const { previewConnectionRequestWithLLM } = require('./utilities/jobHandlers/previewConnectionRequestWithLLM');
const { 
    createIncident, 
    getIncidents, 
    getIncidentsByType,
    deleteIncident, 
    deleteIncidentsByType 
} = require('./utilities/methods/coreMethods/incidentTracker');
const { createAnthropicClient } = require('./utilities/llm/claudeClient');

/**
 * Bind all job handler methods to the worker instance
 * @param {Object} worker - The ClientWorker instance
 */
function bindJobHandlers(worker) {
    worker.getLinkedinSearchId = getLinkedinSearchId.bind(worker);
    worker.snPeopleSearch = snPeopleSearch.bind(worker);
    worker.cPostSearch = cPostSearch.bind(worker);
    worker.cPeopleSearch = cPeopleSearch.bind(worker);
    worker.cCompanySearch = cCompanySearch.bind(worker);
    worker.createLNPost = createLNPost.bind(worker);
    worker.sendLNInvites = sendLNInvites.bind(worker);
    worker.sendLNInvitesWithLLM = require('./utilities/jobHandlers/sendLNInvitesWithLLM').sendLNInvitesWithLLM.bind(worker);
    worker.sendLISNInvites = require('./utilities/jobHandlers/sendLISNInvites').sendLISNInvites.bind(worker);
    worker.sendLISNInvitesWithLLM = require('./utilities/jobHandlers/sendLISNInvitesWithLLM').sendLISNInvitesWithLLM.bind(worker);
    worker.cleanOldInvites = require('./utilities/jobHandlers/cleanOldInvites').cleanOldInvites.bind(worker);
    worker.inviteTest = inviteTest.bind(worker);
    worker.previewConnectionRequestWithLLM = previewConnectionRequestWithLLM.bind(worker);
    worker.sleep = sleep.bind(worker);
    worker.wakeup = wakeup.bind(worker);
    worker.startWeekCleanup = startWeekCleanup.bind(worker);
    worker.startDayCleanup = startDayCleanup.bind(worker);
    //worker.recentInviteSync = recentInviteSync.bind(worker);
}

/**
 * Bind all management methods to the worker instance
 * @param {Object} worker - The ClientWorker instance
 */
function bindManagementMethods(worker) {
    worker.getScheduledTasks = getScheduledTasksBeta.bind(worker);
    worker.apiLimitReachedCleanup = apiLimitReachedCleanup.bind(worker);
    worker.algorithmSchedulerBeta = algorithmSchedulerBeta.bind(worker);
    worker._scheduleLightWeekend = _scheduleLightWeekend.bind(worker);
    worker._computeDailyQuotas = _computeDailyQuotas.bind(worker);
    worker._computeCallsForDay = _computeCallsForDay.bind(worker);
    worker._computeTimeWindow = _computeTimeWindow.bind(worker);
    worker._computeTrancheCount = _computeTrancheCount.bind(worker);
    worker._fillTranches = _fillTranches.bind(worker);
    worker.getApiMethod = getApiMethod.bind(worker);
    worker.notificationCleanup = notificationCleanupMethod().bind(worker);
}

/**
 * Bind incident tracker methods to the worker instance
 * @param {Object} worker - The ClientWorker instance
 */
function bindIncidentMethods(worker) {
    worker.createIncident = createIncident.bind(worker);
    worker.getIncidents = getIncidents.bind(worker);
    worker.getIncidentsByType = getIncidentsByType.bind(worker);
    worker.deleteIncident = deleteIncident.bind(worker);
    worker.deleteIncidentsByType = deleteIncidentsByType.bind(worker);
}

/**
 * Initialize all methods that require async setup
 * @param {Object} worker - The ClientWorker instance
 */
function initializeAsyncMethods(worker) {
    worker.apiCleanup = apiCleanupMethod().bind(worker);
    worker.apiSync = apiSyncMethod().bind(worker);
    worker.notificationSync = notificationSyncMethod().bind(worker);
    worker.notificationPull = notificationPullMethod().bind(worker);
    worker.performInitialSync = require('./utilities/methods/coreMethods/1_performInitialSync').performInitialSync.bind(worker);
}

/**
 * Initialize all worker methods and dependencies
 * This is the main entry point for setting up the worker
 * @param {Object} worker - The ClientWorker instance
 */
function initializeWorkerMethods(worker) {
    bindJobHandlers(worker);
    bindManagementMethods(worker);
    bindIncidentMethods(worker);
    initializeAsyncMethods(worker);
    
    // Initialize per-worker Anthropic client for LLM tasks
    worker.anthropic = createAnthropicClient();
    
    worker.logger?.debug('Worker methods initialized', {
        jobHandlers: [
            'getLinkedinSearchId',
            'snPeopleSearch',
            'cPostSearch',
            'cPeopleSearch',
            'cCompanySearch',
            'createLNPost',
            'sendLNInvites',
            'sendLNInvitesWithLLM',
            'sendLISNInvites',
            'sendLISNInvitesWithLLM',
            'previewConnectionRequestWithLLM',
            'cleanOldInvites',
            'inviteTest',
            'sleep',
            'wakeup',
            'startWeekCleanup',
            'startDayCleanup',
            //'recentInviteSync'
        ],
        managementMethods: [
            'getScheduledTasks',
            'apiLimitReachedCleanup',
            'algorithmSchedulerBeta',
            '_scheduleLightWeekend',
            '_computeDailyQuotas',
            '_computeCallsForDay',
            '_computeTimeWindow',
            '_computeTrancheCount',
            '_fillTranches',
            'getApiMethod',
            'notificationCleanup'
        ],
        incidentMethods: [
            'createIncident',
            'getIncidents',
            'getIncidentsByType',
            'deleteIncident',
            'deleteIncidentsByType'
        ],
        asyncMethods: [
            'apiCleanup',
            'apiSync',
            'notificationSync',
            'notificationPull',
            'performInitialSync'
        ]
    });
}

module.exports = {
    initializeWorkerMethods,
    bindJobHandlers,
    bindManagementMethods,
    bindIncidentMethods,
    initializeAsyncMethods
};
