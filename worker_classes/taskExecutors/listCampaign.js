const { parentPort } = require('worker_threads');
const { runListCampaignCommentOutreach } = require('../utilities/jobHandlers/runListCampaignCommentOutreach');
const { runListCampaignConnectionRequests } = require('../utilities/jobHandlers/runListCampaignConnectionRequests');

async function execute(task, processor) {
    const taskId = task.id || `list-campaign-${Date.now()}`;

    try {
        processor.currentTask = task;

        let result;
        if (task.type === 'LIST_CAMPAIGN_CONNECTION_REQUEST' || task.type === 'list_followup') {
            result = await runListCampaignConnectionRequests.call(processor, {
                listCampaignId: task.input?.listCampaignId,
                callNumber: task.input?.callNumber || task.calls,
            });
        } else {
            result = await runListCampaignCommentOutreach.call(processor, {
                listCampaignId: task.input?.listCampaignId,
                callNumber: task.input?.callNumber || task.calls,
            });
        }

        parentPort.postMessage({
            type: 'taskComplete',
            taskType: task.type,
            notification: result.message,
            taskId,
            data: result,
        });
    } catch (error) {
        processor.logger.error('Error performing list campaign task', {
            taskId,
            taskType: task.type,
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