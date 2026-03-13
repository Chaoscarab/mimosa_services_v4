const { parentPort } = require('worker_threads');
const { followUpConnection } = require('../jobHandlers/followUpConnection');

/**
 * Follow Up Connection Executor
 * Handles connection requests, follow-up messages, and interaction summaries.
 */
async function execute(task, processor) {
    const taskId = task.id || `cc-followup-${Date.now()}`;

    try {
        processor.currentTask = task;

        processor.logger.info('Executing Content Coach follow-up', {
            taskId,
            action: task.input?.action,
            leadName: task.input?.lead?.name
        });

        const result = await followUpConnection.call(processor, task.input);

        parentPort.postMessage({
            type: "taskComplete",
            taskType: task.type,
            taskId,
            data: result,
            notification: result.success
                ? `Follow-up ${task.input?.action}: ${result.leadName || 'lead'}`
                : `Follow-up failed: ${result.message}`
        });

    } catch (error) {
        processor.logger.error('Content Coach follow-up executor error', {
            taskId,
            error: error.message,
            stack: error.stack
        });

        parentPort.postMessage({
            type: "taskError",
            taskType: task.type,
            taskId,
            error: error.message
        });
        throw error;
    }
}

module.exports = { execute };
