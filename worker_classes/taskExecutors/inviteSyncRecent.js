const { parentPort } = require('worker_threads');

/**
 * Recent Invite Sync executor - syncs only recent invites
 */
async function execute(task, processor) {
    const taskId = task.id || `sync-recent-${Date.now()}`;
    
    try {
        processor.currentTask = task;
        let results = await processor.recentInviteSync();
        
        if (results.success === true) {
            processor.logger.info('start Invite sync completed successfully', { taskId });
            parentPort.postMessage({
                type: "taskComplete",
                taskType: task.type,
                notification: `start Invite sync completed successfully`,
                taskId: taskId
            });
        } else if (results.success === false && results.message === 'Interrupted') {
            processor.logger.info('start Invite sync interrupted, re-queuing task to resume', { taskId });
            processor.scheduledTasks.unshift(task);
            processor.currentTask = null;
            return; // Exit early without sending taskComplete
        } else if (results.success === false && results.errors && results.errors.length > 0) {
            processor.logger.warn('start Invite sync encountered errors', { 
                taskId, 
                errors: results.errors 
            });
            parentPort.postMessage({
                type: "taskComplete",
                taskType: task.type,
                notification: `start Invite sync encountered errors`,
                taskId: taskId,
                errors: results.errors
            });
            processor.pause();
        } else {
            processor.logger.warn('start Invite sync failed', { taskId, message: results.message });
            parentPort.postMessage({
                type: "taskComplete",
                taskType: task.type,
                notification: results.message || `start Invite sync failed`,
                taskId: taskId
            });
            processor.pause();
        }
    } catch (e) {
        processor.logger.error('Error performing invite_sync_recent task', { 
            taskId, 
            error: e.message, 
            stack: e.stack 
        });
        parentPort.postMessage({
            type: "taskError",
            taskType: task.type,
            taskId: taskId,
            error: e.message
        });
        processor.pause();
    } finally {
        processor.currentTask = null;
    }
}

module.exports = { execute };
