const { parentPort } = require('worker_threads');

/**
 * Worker Message Handlers - Handle all incoming messages from WorkerManager
 * This module sets up all parentPort message listeners for the worker
 */

/**
 * Handle task posted messages - request task details
 */
async function handleTaskPosted(message, processor) {
    const { taskType, taskId } = message;
    
    processor.logger.info(`Received task: ${taskType} with ID: ${taskId}`);
    
    parentPort.postMessage({
        type: "getTask",
        taskId: taskId
    });
}

/**
 * Handle getTask messages - receive and queue impromptu tasks
 */
async function handleGetTask(message, processor) {
    const task = message.task;
    if (!task) {
        processor.logger?.error('No task details received');
        return;
    }
    
    // Check if worker is fully initialized and running
    if (!processor.running || !processor.getApiMethod) {
        const errorMsg = !processor.running 
            ? 'Worker not started yet' 
            : 'Worker not fully initialized - getApiMethod is not available';
        
        if (processor.logger) {
            processor.logger.error(errorMsg, { taskId: task.id });
        }
        
        parentPort.postMessage({
            type: "taskError",
            taskId: task.id,
            error: errorMsg
        });
        return;
    }
    
    try {
        switch (task.task) {
            case 'linkedin_search_id':
                await queueLinkedinSearchIdTask(task, processor);
                break;
            case 'sn_people_search':
                await queueSNPeopleSearchTask(task, processor);
                break;
            case 'invite_test':
                await queueInviteTestTask(task, processor);
                break;
            case 'connection_request':
                await queueConnectionRequestTask(task, processor);
                break;
            case 'preview_connection_request':
                await queuePreviewConnectionRequestTask(task, processor);
                break;
            case 'c_post_search':
                await queueCPostSearchTask(task, processor);
                break;
            case 'c_people_search':
                await queueCPeopleSearchTask(task, processor);
                break;
            case 'c_company_search':
                await queueCCompanySearchTask(task, processor);
                break;
            case 'post_engagement_task_update':
                await queuePostEngagementTaskUpdate(task, processor);
                break;
            default:
                throw new Error(`Unknown task type: ${task.task}`);
        }
    } catch (error) {
        processor.logger.error('Task execution error:', error);
        parentPort.postMessage({
            type: "taskError",
            taskId: task.id,
            error: error.message
        });
    }
}

/**
 * Queue LinkedIn search ID task with API limit checking
 */
async function queueLinkedinSearchIdTask(task, processor) {
    processor.logger.info('Received LinkedIn search ID task - adding to queue', { taskId: task.id });
    
    const apiLabel = 'LINKEDIN_GET-SEARCH-PARAMS';
    const apiLimit = await processor.getApiMethod(apiLabel);
    
    if (!apiLimit) {
        throw new Error(`No API limit found for ${apiLabel}`);
    }
    
    if (apiLimit.calls_made_day >= apiLimit.limit_day) {
        parentPort.postMessage({
            type: "taskRejected",
            taskId: task.id,
            reason: "Daily API limit reached"
        });
        return;
    }
    
    if (apiLimit.calls_made_week >= apiLimit.limit_week) {
        parentPort.postMessage({
            type: "taskRejected", 
            taskId: task.id,
            reason: "Weekly API limit reached"
        });
        return;
    }
    
    const impromptuTask = {
        type: 'linkedin_search_id',
        id: task.id,
        input: task.input
    };
    
    processor.logger.info('PUSHING linkedin_search_id task to impromptu queue', { 
        taskId: task.id,
        taskInput: task.input,
        queueLengthBefore: processor.impromptuTasks.length
    });
    processor.impromptuTasks.push(impromptuTask);
    
    processor.logger.info('Task PUSHED to impromptu queue', { 
        taskId: task.id,
        queueLengthAfter: processor.impromptuTasks.length
    });
    
    interruptCurrentTask(processor);
    processor.triggerTaskProcessing();
}

/**
 * Queue Sales Navigator people search task with API limit checking
 */
async function queueSNPeopleSearchTask(task, processor) {
    processor.logger.info('Received LinkedIn people search task - adding to queue', { 
        taskId: task.id,
        searchName: task.input?.searchParams?.name || 'unnamed'
    });
    
    const apiLabel = 'LINKEDIN_SALES_NAVIGATOR_SEARCH';
    const apiLimit = await processor.getApiMethod(apiLabel);
    
    if (!apiLimit) {
        throw new Error(`No API limit found for ${apiLabel}`);
    }
    
    if (apiLimit.calls_made_day >= apiLimit.limit_day) {
        parentPort.postMessage({
            type: "taskRejected",
            taskId: task.id,
            reason: "Daily API limit reached"
        });
        return;
    }
    
    if (apiLimit.calls_made_week >= apiLimit.limit_week) {
        parentPort.postMessage({
            type: "taskRejected", 
            taskId: task.id,
            reason: "Weekly API limit reached"
        });
        return;
    }
    
    const impromptuTask = {
        type: 'sn_people_search',
        id: task.id,
        input: task.input
    };
    
    processor.logger.info('Pushing people search task to impromptu queue', { taskId: task.id });
    processor.impromptuTasks.push(impromptuTask);
    
    interruptCurrentTask(processor);
    processor.triggerTaskProcessing();
}

/**
 * Queue invite test task with API limit checking for multiple APIs
 */
async function queueInviteTestTask(task, processor, impromptuType = 'invite_test') {
    processor.logger.info('Received invite test task - adding to queue', { taskId: task.id });
    
    const apiLabel = 'LINKEDIN_CLASSIC_PEOPLE_SEARCH';
    const apiLimit = await processor.getApiMethod(apiLabel);
    
    const apiLabel2 = 'LINKEDIN_INVITE_CLASSIC';
    const apiLimit2 = await processor.getApiMethod(apiLabel2);

    processor.logger.info('API limits retrieved for invite_test', {
        apiLabel: {
            label: apiLabel,
            found: !!apiLimit,
            calls_made_day: apiLimit?.calls_made_day,
            limit_day: apiLimit?.limit_day,
            calls_made_week: apiLimit?.calls_made_week,
            limit_week: apiLimit?.limit_week
        },
        apiLabel2: {
            label: apiLabel2,
            found: !!apiLimit2,
            calls_made_day: apiLimit2?.calls_made_day,
            limit_day: apiLimit2?.limit_day,
            calls_made_week: apiLimit2?.calls_made_week,
            limit_week: apiLimit2?.limit_week
        }
    });

    if (!apiLimit || !apiLimit2) {
        processor.logger.error('API limits not found', {
            apiLabel,
            apiLabel2,
            apiLimitExists: !!apiLimit,
            apiLimit2Exists: !!apiLimit2
        });
        throw new Error(`No API limit found for ${apiLabel} or ${apiLabel2}`);
    }
    
    if (apiLimit.calls_made_day >= apiLimit.limit_day || apiLimit2.calls_made_day >= apiLimit2.limit_day) {
        processor.logger.warn('Daily API limit check failed', {
            apiLabel: {
                calls_made_day: apiLimit.calls_made_day,
                limit_day: apiLimit.limit_day,
                exceeded: apiLimit.calls_made_day >= apiLimit.limit_day
            },
            apiLabel2: {
                calls_made_day: apiLimit2.calls_made_day,
                limit_day: apiLimit2.limit_day,
                exceeded: apiLimit2.calls_made_day >= apiLimit2.limit_day
            }
        });
        parentPort.postMessage({
            type: "taskRejected",
            taskId: task.id,
            reason: "Daily API limit reached"
        });
        return;
    }
    
    if (apiLimit.calls_made_week >= apiLimit.limit_week || apiLimit2.calls_made_week >= apiLimit2.limit_week) {
        processor.logger.warn('Weekly API limit check failed', {
            apiLabel: {
                calls_made_week: apiLimit.calls_made_week,
                limit_week: apiLimit.limit_week,
                exceeded: apiLimit.calls_made_week >= apiLimit.limit_week
            },
            apiLabel2: {
                calls_made_week: apiLimit2.calls_made_week,
                limit_week: apiLimit2.limit_week,
                exceeded: apiLimit2.calls_made_week >= apiLimit2.limit_week
            }
        });
        parentPort.postMessage({
            type: "taskRejected", 
            taskId: task.id,
            reason: "Weekly API limit reached"
        });
        return;
    }
    
    const impromptuTask = {
        type: impromptuType,
        id: task.id,
    };
    
    processor.logger.info('Pushing task to impromptu queue', { taskId: task.id });
    processor.impromptuTasks.push(impromptuTask);
    
    interruptCurrentTask(processor);
    processor.triggerTaskProcessing();
}

/**
 * Queue connection request task with API limit checks (shares invite API budget)
 */
async function queueConnectionRequestTask(task, processor) {
    processor.logger.info('Received connection request task - adding to queue', { taskId: task.id });
    await queueInviteTestTask(task, processor, 'connection_request');
}

async function queuePreviewConnectionRequestTask(task, processor) {
    processor.logger.info('Received preview connection request task - adding to queue', {
        taskId: task.id,
        searchType: task.input?.searchType,
        peopleSearchId: task.input?.peopleSearchId
    });

    const searchType = task.input?.searchType;
    const searchApiLabel = searchType === 'sn'
        ? 'LINKEDIN_SALES_NAVIGATOR_SEARCH'
        : 'LINKEDIN_CLASSIC_PEOPLE_SEARCH';

    const searchApi = await processor.getApiMethod(searchApiLabel);
    const profileApi = await processor.getApiMethod('LINKEDIN_GET_PROFILE_BY_IDENTIFIER');
    const ownProfileApi = await processor.getApiMethod('LINKEDIN_GET_OWN_PROFILE');

    if (!searchApi || !profileApi || !ownProfileApi) {
        throw new Error(`Missing API limits for preview connection request: ${searchApiLabel}, LINKEDIN_GET_PROFILE_BY_IDENTIFIER, LINKEDIN_GET_OWN_PROFILE`);
    }

    const dailyExceeded = [searchApi, profileApi, ownProfileApi].some((api) => api.calls_made_day >= api.limit_day);
    if (dailyExceeded) {
        parentPort.postMessage({
            type: 'taskRejected',
            taskId: task.id,
            reason: 'Daily API limit reached'
        });
        return;
    }

    const weeklyExceeded = [searchApi, profileApi, ownProfileApi].some((api) => api.calls_made_week >= api.limit_week);
    if (weeklyExceeded) {
        parentPort.postMessage({
            type: 'taskRejected',
            taskId: task.id,
            reason: 'Weekly API limit reached'
        });
        return;
    }

    const impromptuTask = {
        type: 'preview_connection_request',
        id: task.id,
        input: task.input
    };

    processor.impromptuTasks.push(impromptuTask);
    interruptCurrentTask(processor);
    processor.triggerTaskProcessing();
}

/**
 * Queue classic post search task with API limit checking
 */
async function queueCPostSearchTask(task, processor) {
    processor.logger.info('Received classic post search task - adding to queue', { 
        taskId: task.id,
        searchName: task.input?.searchParams?.name || 'unnamed'
    });
    
    const apiLabel = 'LINKEDIN_CLASSIC_PEOPLE_SEARCH';
    const apiLimit = await processor.getApiMethod(apiLabel);
    
    if (!apiLimit) {
        throw new Error(`No API limit found for ${apiLabel}`);
    }
    
    if (apiLimit.calls_made_day >= apiLimit.limit_day) {
        parentPort.postMessage({
            type: "taskRejected",
            taskId: task.id,
            reason: "Daily API limit reached"
        });
        return;
    }
    
    if (apiLimit.calls_made_week >= apiLimit.limit_week) {
        parentPort.postMessage({
            type: "taskRejected", 
            taskId: task.id,
            reason: "Weekly API limit reached"
        });
        return;
    }
    
    const impromptuTask = {
        type: 'c_post_search',
        id: task.id,
        input: task.input
    };
    
    processor.logger.info('Pushing post search task to impromptu queue', { taskId: task.id });
    processor.impromptuTasks.push(impromptuTask);
    
    interruptCurrentTask(processor);
    processor.triggerTaskProcessing();
}

async function queueCPeopleSearchTask(task, processor) {
    processor.logger.info('Received classic people search task - adding to queue', { 
        taskId: task.id,
        searchName: task.input?.searchParams?.name || 'unnamed'
    });
    
    const apiLabel = 'LINKEDIN_CLASSIC_PEOPLE_SEARCH';
    const apiLimit = await processor.getApiMethod(apiLabel);
    
    if (!apiLimit) {
        throw new Error(`No API limit found for ${apiLabel}`);
    }
    
    if (apiLimit.calls_made_day >= apiLimit.limit_day) {
        parentPort.postMessage({
            type: "taskRejected",
            taskId: task.id,
            reason: "Daily API limit reached"
        });
        return;
    }
    
    if (apiLimit.calls_made_week >= apiLimit.limit_week) {
        parentPort.postMessage({
            type: "taskRejected", 
            taskId: task.id,
            reason: "Weekly API limit reached"
        });
        return;
    }
    
    const impromptuTask = {
        type: 'c_people_search',
        id: task.id,
        input: task.input
    };
    
    processor.logger.info('Pushing people search task to impromptu queue', { taskId: task.id });
    processor.impromptuTasks.push(impromptuTask);
    
    interruptCurrentTask(processor);
    processor.triggerTaskProcessing();
}

async function queueCCompanySearchTask(task, processor) {
    processor.logger.info('Received classic company search task - adding to queue', { 
        taskId: task.id,
        searchName: task.input?.searchParams?.name || 'unnamed'
    });
    
    const apiLabel = 'LINKEDIN_CLASSIC_PEOPLE_SEARCH';
    const apiLimit = await processor.getApiMethod(apiLabel);
    
    if (!apiLimit) {
        throw new Error(`No API limit found for ${apiLabel}`);
    }
    
    if (apiLimit.calls_made_day >= apiLimit.limit_day) {
        parentPort.postMessage({
            type: "taskRejected",
            taskId: task.id,
            reason: "Daily API limit reached"
        });
        return;
    }
    
    if (apiLimit.calls_made_week >= apiLimit.limit_week) {
        parentPort.postMessage({
            type: "taskRejected", 
            taskId: task.id,
            reason: "Weekly API limit reached"
        });
        return;
    }
    
    const impromptuTask = {
        type: 'c_company_search',
        id: task.id,
        input: task.input
    };
    
    processor.logger.info('Pushing company search task to impromptu queue', { taskId: task.id });
    processor.impromptuTasks.push(impromptuTask);
    
    interruptCurrentTask(processor);
    processor.triggerTaskProcessing();
}

/**
 * Queue post engagement task update - interrupts current task if it's post_engagement
 */
async function queuePostEngagementTaskUpdate(task, processor) {
    processor.logger.info('Received post engagement task update', {
        taskId: task.id,
        postEngagementSearchId: task.input?.postEngagementSearchId,
        isUpdate: task.input?.isUpdate
    });
    
    const impromptuTask = {
        type: 'post_engagement_task_update',
        id: task.id,
        input: task.input
    };
    
    processor.impromptuTasks.push(impromptuTask);
    
    // If current task is post_engagement, interrupt to re-retrieve data
    if (processor.currentTask && processor.currentTask.type === 'post_engagement') {
        processor.logger.info('Current task is post_engagement - interrupting to reload data');
        interruptCurrentTask(processor);
    }
    
    processor.triggerTaskProcessing();
}

/**
 * Interrupt current task to prioritize impromptu tasks
 */
function interruptCurrentTask(processor) {
    if (processor.timeoutHandler && processor.timeoutHandler.resolveProcessor && !processor.timeoutHandler.isResolved) {
        processor.logger.info('Interrupting current timeout handler');
        processor.timeoutHandler.interrupt();
        
        if (processor.currentTask) {
            processor.logger.info('Saving current task back to scheduled queue');
            processor.scheduledTasks.unshift(processor.currentTask);
            processor.currentTask = null;
        }
    }
}

/**
 * Handle user interrupt messages
 */
async function handleUserInterrupt(message, processor) {
    const { submissionType } = message;
    processor.logger.info(`Received user submission of type: ${submissionType}`);
    
    switch (submissionType) {
        case "linkedin_invite_classic":
            break;
        case "linkedin_create_post":
            if (processor.currentTask && processor.currentTask.type === 'LINKEDIN_CREATE_POST') {
                if (processor.timeoutHandler) {
                    processor.timeoutHandler.interrupt();
                }
                if (processor.currentTask) {
                    processor.scheduledTasks.unshift(processor.currentTask);
                }
            }
            break;
        case "interrupt_sleep":
            // Interrupt any sleep or wakeup task
            if (processor.currentTask && 
                (processor.currentTask.type === 'long_sleep' || 
                 processor.currentTask.type === 'short_sleep' || 
                 processor.currentTask.type === 'wakeUp')) {
                
                processor.logger.info('Interrupting current sleep/wakeup task', {
                    taskType: processor.currentTask.type,
                    taskLength: processor.currentTask.length
                });
                
                if (processor.timeoutHandler && !processor.timeoutHandler.isResolved) {
                    processor.timeoutHandler.interrupt();
                }
                
                // Clear the current task - don't reschedule sleep tasks
                processor.currentTask = null;
                
                processor.logger.info('Sleep/wakeup task interrupted and removed');
                
                // Trigger task processing to continue with next task
                processor.triggerTaskProcessing();
            } else {
                processor.logger.info('No active sleep/wakeup task to interrupt', {
                    currentTask: processor.currentTask ? processor.currentTask.type : 'none'
                });
            }
            break;
        default:
            processor.logger.warn(`Unknown submission type: ${submissionType}`);
    }
}

/**
 * Handle formUpdate messages — triggered when the user creates, updates, or deletes a post or campaign
 */
async function handleFormUpdate(message, processor) {
    const { action, form, formId, campaignType } = message;
    processor.logger.info(`formUpdate received: ${action} ${form}`, { formId, campaignType });

    if (form === 'post') {
        // Clear the current time-bound watch so it doesn't fire for stale data
        processor.clearTimeBoundWatch();

        if (action === 'delete' && formId) {
            // No reliable post ID in timeBoundTasks, so just re-fetch
        }

        // Re-fetch all time-bound tasks from DB
        try {
            processor.timeBoundTasks = [];
            const tasks = await processor.getScheduledTasks();
            processor.scheduledTasks = Array.isArray(tasks) ? tasks : [];
            processor.logger.info(`TimeBound tasks refreshed after post ${action}`, {
                timeBoundCount: processor.timeBoundTasks.length,
                scheduledBatches: processor.scheduledTasks.length,
            });
        } catch (err) {
            processor.logger.error('Failed to refresh tasks after post update', { error: err.message });
        }

        // Restart the time-bound watcher with updated tasks
        processor.startTimeBoundWatch();

        // If the worker is waiting on a sleep, interrupt it so it re-evaluates its queue
        if (processor.timeoutHandler && processor.timeoutHandler.resolveProcessor && !processor.timeoutHandler.isResolved) {
            processor.timeoutHandler.interrupt();
        }

        parentPort.postMessage({
            type: 'notification',
            notification: `Post ${action}d — schedule refreshed`,
            timestamp: new Date().toISOString(),
        });
    }

    if (form === 'campaign') {
        // Re-fetch scheduled tasks which includes campaigns
        try {
            processor.clearTimeBoundWatch();
            const tasks = await processor.getScheduledTasks();
            processor.scheduledTasks = Array.isArray(tasks) ? tasks : [];
            processor.startTimeBoundWatch();
            processor.logger.info(`Schedule refreshed after campaign ${action}`, {
                timeBoundCount: processor.timeBoundTasks.length,
                scheduledBatches: processor.scheduledTasks.length,
            });
        } catch (err) {
            processor.logger.error('Failed to refresh tasks after campaign update', { error: err.message });
        }

        // If currently running a campaign-related task, interrupt
        const campaignTaskTypes = [
            'LINKEDIN_INVITE_CLASSIC',
            'LINKEDIN_INVITE_SALES_NAVIGATOR',
            'LINKEDIN_SALES_NAVIGATOR_MESSAGE',
            'LIST_CAMPAIGN',
            'LIST_CAMPAIGN_COMMENT',
            'LIST_CAMPAIGN_POST_SEARCH',
            'LIST_CAMPAIGN_CONNECTION_REQUEST',
            'list_followup',
        ];
        if (processor.currentTask && campaignTaskTypes.includes(processor.currentTask.type)) {
            processor.logger.info(`Interrupting current campaign task after ${action}`, {
                currentTaskType: processor.currentTask.type,
            });
            interruptCurrentTask(processor);
        }

        // If sleeping, wake up so it picks up the new schedule
        if (processor.timeoutHandler && processor.timeoutHandler.resolveProcessor && !processor.timeoutHandler.isResolved) {
            processor.timeoutHandler.interrupt();
        }

        parentPort.postMessage({
            type: 'notification',
            notification: `Campaign ${action}d — schedule refreshed`,
            timestamp: new Date().toISOString(),
        });
    }
}

/**
 * Setup all message handlers for the worker
 * @param {Object} processor - The ClientWorker instance
 */
function setupMessageHandlers(processor) {
    parentPort.on('message', async (message) => {
        try {
            switch (message.type) {
                case "start":
                    await processor.start(
                        message.account.providerId,
                        message.account.id,
                        message.testObj || null,
                        message.options || {}
                    );
                    break;
                    
                case "pause":
                    processor.pause();
                    break;
                    
                case "resume":
                    processor.resume();
                    break;
                    
                case "stop":
                    processor.stop();
                    break;
                    
                case "shutdown":
                    processor.testId = message.testId || null;
                    if (processor.testId) {
                        processor.logger.info(`Received shutdown command for testId: ${processor.testId}`);
                    }
                    await processor.shutdown();
                    break;
                
                case "advanceTime":
                    processor.advanceTime(message.milliseconds);
                    parentPort.postMessage({
                        type: "timeAdvanced",
                        newDate: processor.date
                    });
                    break;
                    
                case "userInterrupt":
                    await handleUserInterrupt(message, processor);
                    break;
                    
                case "taskPosted":
                    await handleTaskPosted(message, processor);
                    break;
                    
                case "getTask":
                    await handleGetTask(message, processor);
                    break;
                    
                case "maintenance":
                    const maintenanceResult = await processor.sqlite.performMaintenance();
                    parentPort.postMessage({
                        type: "maintenanceComplete",
                        result: maintenanceResult
                    });
                    break;

                case "getMetrics":
                    const metrics = processor.sqlite.getMetrics();
                    parentPort.postMessage({
                        type: "metrics",
                        data: metrics
                    });
                    break;

                case "getNotifications": {
                    const notifications = await processor.sqlite.helpers.getNotificationsByWorkerId(processor.id);
                    parentPort.postMessage({
                        type: "notificationsResponse",
                        requestId: message.requestId,
                        notifications: notifications || []
                    });
                    break;
                }

                case "getSchedule":
                    parentPort.postMessage({
                        type: "scheduleData",
                        mediaAccountId: processor.mediaAccountId,
                        schedule: (processor.scheduledTasks || []).map(batch =>
                            Array.isArray(batch) ? batch.map(t => ({ type: t.type, calls: t.calls || 1 })) : []
                        ),
                        currentTask: processor.currentTask ? {
                            type: processor.currentTask.type,
                        } : null,
                        tranchesRemaining: (processor.scheduledTasks || []).length,
                        impromptuTasks: (processor.impromptuTasks || []).length,
                    });
                    break;

                case "removeTask":
                    processor.removeTask(message.trancheIndex, message.taskType);
                    break;

                case "taskRejected":
                    processor.logger.info('Task rejected by WorkerManager', {
                        taskId: message.taskId,
                        reason: message.reason
                    });
                    break;

                case "formUpdate":
                    await handleFormUpdate(message, processor);
                    break;
                    
                default:
                    if (processor.logger) {
                        processor.logger.warn(`Unknown message type: ${message.type}`);
                    }
            }
        } catch (error) {
            if (processor.logger) {
                processor.logger.error('Error handling message:', error);
            }
            parentPort.postMessage({
                type: "error",
                error: error.message
            });
        }
    });
}

module.exports = {
    setupMessageHandlers
};
