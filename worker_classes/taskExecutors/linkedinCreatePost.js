const { parentPort } = require('worker_threads');

/**
 * LinkedIn Create Post executor
 */
async function execute(task, processor) {
    const taskId = task.id || `post-${Date.now()}`;
    
    try {
        processor.currentTask = task;
        const results = await processor.createLNPost();
        
        if (results.success === true) {
            processor.logger.info('LinkedIn post created successfully', { taskId });
            parentPort.postMessage({
                type: "taskComplete",
                taskType: task.type,
                notification: `LinkedIn post created successfully`,
                taskId: taskId
            });
        } else if (results.success === false && results.errors) {
            processor.logger.warn('LinkedIn post creation encountered errors', { 
                taskId, 
                errors: results.errors 
            });
            parentPort.postMessage({
                type: "taskComplete",
                taskType: task.type,
                notification: `LinkedIn post creation encountered errors`,
                taskId: taskId,
                errors: results.errors
            });
            processor.pause();
        } else {
            processor.logger.error('LinkedIn post creation failed without specific errors', { taskId });
            parentPort.postMessage({
                type: "taskComplete",
                taskType: task.type,
                notification: `LinkedIn post creation failed`,
                taskId: taskId
            });
            processor.pause();
        }
    } catch (e) {
        processor.logger.error('Error performing LINKEDIN_CREATE_POST task', e);
        throw e;
    }
}

module.exports = { execute };
