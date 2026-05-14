const { parentPort } = require('worker_threads');

async function execute(task, processor) {
    const taskId = task.id || `preview-connection-request-${Date.now()}`;

    try {
        processor.currentTask = task;

        if (!processor.previewConnectionRequestWithLLM) {
            throw new Error('previewConnectionRequestWithLLM method not available for preview_connection_request');
        }

        const result = await processor.previewConnectionRequestWithLLM();

        parentPort.postMessage({
            type: 'taskComplete',
            taskType: task.type,
            taskId,
            data: result,
            notification: result?.generatedMessage
                ? 'Preview connection request generated successfully'
                : 'Preview connection request completed with no eligible profile'
        });
    } catch (error) {
        processor.logger.error('Error performing preview_connection_request task', error);
        throw error;
    } finally {
        processor.currentTask = null;
    }
}

module.exports = { execute };