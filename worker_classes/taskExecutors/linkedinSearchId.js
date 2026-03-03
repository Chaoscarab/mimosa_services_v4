const { parentPort } = require('worker_threads');

/**
 * LinkedIn Search ID executor - fetches LinkedIn parameters by keyword and type
 */
async function execute(task, processor) {
    try {
        processor.logger.info('Executing LinkedIn search ID fetch', {
            taskId: task.id,
            keyword: task.input.keyword,
            parameterType: task.input.parameterType,
            limit: task.input.limit
        });
        
        const result = await processor.getLinkedinSearchId(task.input);
        
        processor.logger.info('LinkedIn search completed successfully', {
            taskId: task.id,
            resultType: typeof result,
            resultIsArray: Array.isArray(result),
            resultLength: Array.isArray(result) ? result.length : 'not_array'
        });
        
        processor.logger.info('SENDING taskComplete message to manager', {
            taskId: task.id,
            messageType: 'taskComplete',
            dataLength: Array.isArray(result) ? result.length : 'not_array'
        });
        
        parentPort.postMessage({
            type: "taskComplete",
            taskId: task.id,
            data: result
        });
        
        processor.logger.info('taskComplete message SENT to manager', { taskId: task.id });
    } catch (e) {
        processor.logger.error('Error performing linkedin_search_id task', {
            taskId: task.id,
            error: e.message,
            stack: e.stack
        });
        
        parentPort.postMessage({
            type: "taskError",
            taskId: task.id,
            error: e.message
        });
        throw e;
    }
}

module.exports = { execute };
