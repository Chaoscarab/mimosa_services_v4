const { parentPort } = require('worker_threads');

/**
 * LinkedIn Invite Classic LLM executor - sends classic invites using generated LLM messages
 */
async function execute(task, processor) {
    const taskId = task.id || `invite-classic-llm-${Date.now()}`;

    try {
        processor.currentTask = task;
        const results = await processor.sendLNInvitesWithLLM();

        if (results.success === true) {
            processor.logger.info('Classic LinkedIn LLM invite sequence completed successfully', { taskId });
            parentPort.postMessage({
                type: 'taskComplete',
                taskType: task.type,
                notification: results.interrupted
                    ? 'Classic LinkedIn LLM invite sequence interrupted - will resume after pending tasks'
                    : 'Classic LinkedIn LLM invite sequence completed successfully',
                taskId
            });
        } else if (results.success === false && results.errors) {
            processor.logger.warn('Classic LinkedIn LLM invite sequence encountered errors', {
                taskId,
                errors: results.errors
            });
            parentPort.postMessage({
                type: 'taskComplete',
                taskType: task.type,
                notification: 'Classic LinkedIn LLM invite sequence encountered errors',
                taskId,
                errors: results.errors
            });
            processor.pause();
        } else {
            processor.logger.error('Classic LinkedIn LLM invite sequence failed without specific errors', {
                taskId,
                results
            });
            parentPort.postMessage({
                type: 'taskComplete',
                taskType: task.type,
                notification: 'Classic LinkedIn LLM invite delivery failed',
                taskId
            });
            processor.pause();
        }
    } catch (e) {
        processor.logger.error('Error performing LINKEDIN_INVITE_CLASSIC_LLM task', e);
        throw e;
    }
}

module.exports = { execute };
