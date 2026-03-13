const { parentPort } = require('worker_threads');
const { monitorEngagement } = require('../jobHandlers/monitorEngagement');

/**
 * Monitor Engagement Executor
 * Polls for replies to our comments and queues follow-up actions.
 */
async function execute(task, processor) {
    const taskId = task.id || `cc-monitor-${Date.now()}`;

    try {
        processor.currentTask = task;

        processor.logger.info('Executing Content Coach engagement monitoring', {
            taskId,
            mediaAccountId: task.input?.mediaAccountId
        });

        const result = await monitorEngagement.call(processor, task.input);

        parentPort.postMessage({
            type: "taskComplete",
            taskType: task.type,
            taskId,
            data: result,
            notification: `Monitored ${result.results?.postsChecked || 0} posts, ${result.results?.newReplies || 0} new replies`
        });

        // If monitoring found actions to queue, send them as follow-up tasks
        if (result.results?.actionsQueued?.length > 0) {
            parentPort.postMessage({
                type: "queueTasks",
                tasks: result.results.actionsQueued
            });
        }

    } catch (error) {
        processor.logger.error('Content Coach monitor executor error', {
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
