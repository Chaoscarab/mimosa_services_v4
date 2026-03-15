const { parentPort } = require('worker_threads');

/**
 * Invite Cleanup executor - cancels old pending invitations
 */
async function execute(task, processor) {
    const taskId = task.id || `invite-cleanup-${Date.now()}`;

    try {
        processor.currentTask = task;
        const results = await processor.cleanOldInvites();

        if (results.success === true) {
            processor.logger.info('Invite cleanup completed successfully', { taskId, message: results.message });
            parentPort.postMessage({
                type: "taskComplete",
                taskType: task.type,
                notification: results.message,
                taskId: taskId
            });
        } else {
            processor.logger.warn('Invite cleanup encountered issues', { taskId, results });
            parentPort.postMessage({
                type: "taskComplete",
                taskType: task.type,
                notification: `Invite cleanup finished with issues`,
                taskId: taskId
            });
        }
    } catch (e) {
        processor.logger.error('Error performing INVITE_CLEANUP task', e);
        throw e;
    }
}

module.exports = { execute };
