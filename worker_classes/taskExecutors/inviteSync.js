const { parentPort } = require('worker_threads');

/**
 * Invite Sync executor - fetches and syncs sent/received invites
 */
async function execute(task, processor) {
    const taskId = task.id || `sync-${Date.now()}`;
    
    try {
        processor.currentTask = task;
        let results = await processor.inviteSync();
        
        if (results.success === true) {
            processor.logger.info('Invite sync completed successfully', { taskId });
            parentPort.postMessage({
                type: "taskComplete",
                taskType: task.type,
                notification: `Invite sync completed successfully`,
                taskId: taskId
            });
        } else if (results.success === false && results.message === 'Interrupted') {
            processor.logger.info('Invite sync interrupted, re-queuing task to resume', { taskId });
            processor.scheduledTasks.unshift(task);
            processor.currentTask = null;
            return; // Exit early without sending taskComplete
        } else if (results.success === false && results.errors && results.errors.length > 0) {
            processor.logger.warn('Invite sync encountered errors', { taskId, errors: results.errors });
            parentPort.postMessage({
                type: "taskComplete",
                taskType: task.type,
                notification: `Invite sync encountered errors`,
                taskId: taskId,
                errors: results.errors
            });
            processor.pause();
        } else {
            processor.logger.warn('Invite sync failed', { taskId, message: results.message });
            parentPort.postMessage({
                type: "taskComplete",
                taskType: task.type,
                notification: results.message || `Invite sync failed`,
                taskId: taskId
            });
            processor.pause();
        }
    } catch (e) {
        processor.logger.error('Error performing invite_sync task', { 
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
