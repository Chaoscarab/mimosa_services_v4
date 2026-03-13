const { parentPort } = require('worker_threads');
const { engagementCampaign } = require('../jobHandlers/engagementCampaign');

/**
 * Engagement Campaign Executor
 * Runs the full engagement campaign pipeline for a batch of profiles.
 */
async function execute(task, processor) {
    const taskId = task.id || `cc-campaign-${Date.now()}`;

    try {
        processor.currentTask = task;

        processor.logger.info('Executing Content Coach engagement campaign', {
            taskId,
            campaignId: task.input?.campaign?.id
        });

        const result = await engagementCampaign.call(processor, task.input);

        parentPort.postMessage({
            type: "taskComplete",
            taskType: task.type,
            taskId,
            data: result,
            notification: `Campaign batch: ${result.results?.commentsMade || 0} comments posted`
        });

    } catch (error) {
        processor.logger.error('Content Coach campaign executor error', {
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
