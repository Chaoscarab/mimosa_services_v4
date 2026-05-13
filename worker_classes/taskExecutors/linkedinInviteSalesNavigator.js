const { parentPort } = require('worker_threads');

/**
 * LinkedIn Invite Sales Navigator executor - sends invites using Sales Navigator API
 */
async function execute(task, processor) {
    const taskId = task.id || `invite-sn-${Date.now()}`;
    
    try {
        processor.currentTask = task;
        const results = await processor.sendLISNInvitesWithLLM();
        
        if (results.success === true) {
            processor.logger.info('LinkedIn invite sequence completed successfully', { taskId });
            parentPort.postMessage({
                type: "taskComplete",
                taskType: task.type,
                notification: results.interrupted 
                    ? `LinkedIn invite sequence interrupted - will resume after pending tasks`
                    : `LinkedIn invite sequence completed successfully`,
                taskId: taskId
            });
        } else if (results.success === false && results.errors) {
            processor.logger.warn('LinkedIn invite sequence encountered errors', { 
                taskId, 
                errors: results.errors 
            });
            parentPort.postMessage({
                type: "taskComplete",
                taskType: task.type,
                notification: `LinkedIn invite sequence encountered errors`,
                taskId: taskId,
                errors: results.errors
            });
            processor.pause();
        } else {
            processor.logger.error('LinkedIn invite sequence failed without specific errors', { 
                taskId, 
                results: results 
            });
            parentPort.postMessage({
                type: "taskComplete",
                taskType: task.type,
                notification: `LinkedIn invite delivery failed`,
                taskId: taskId
            });
            processor.pause();
        }
    } catch (e) {
        processor.logger.error('Error performing LINKEDIN_SALES_NAVIGATOR_MESSAGE task', e);
        throw e;
    }
}

module.exports = { execute };
