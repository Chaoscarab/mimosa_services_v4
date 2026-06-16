const { parentPort } = require('worker_threads');
const { runListCampaignCommentOutreach } = require('../utilities/jobHandlers/runListCampaignCommentOutreach');

async function execute(task, processor) {
    const taskId = task.id || `list-campaign-${Date.now()}`;

    try {
        processor.currentTask = task;

        const result = await runListCampaignCommentOutreach.call(processor, {
            listCampaignId: task.input?.listCampaignId,
            callNumber: task.input?.callNumber || task.calls,
        });

        parentPort.postMessage({
            type: 'taskComplete',
            taskType: task.type,
            notification: result.message,
            taskId,
            data: result,
        });
    } catch (error) {
        processor.logger.error('Error performing LIST_CAMPAIGN_COMMENT task', {
            taskId,
            error: error.message,
            stack: error.stack,
        });

        parentPort.postMessage({
            type: 'taskError',
            taskType: task.type,
            taskId,
            error: error.message,
        });
        throw error;
    }
}

module.exports = { execute };