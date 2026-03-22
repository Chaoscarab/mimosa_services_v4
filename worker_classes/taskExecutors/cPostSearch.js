const { parentPort } = require('worker_threads');

/**
 * Classic Post Search executor - searches LinkedIn posts via Unipile classic API
 */
async function execute(task, processor) {
    try {
        processor.logger.info('Executing classic post search', {
            taskId: task.id,
            searchName: task.input.searchParams?.name || 'unnamed',
            paramCount: Object.keys(task.input.searchParams || {}).length
        });

        const result = await processor.cPostSearch(task.input);

        processor.logger.info('Classic post search completed successfully', {
            taskId: task.id,
            resultCount: result?.results?.length || 0
        });

        parentPort.postMessage({
            type: "taskComplete",
            taskId: task.id,
            data: result
        });
    } catch (e) {
        processor.logger.error('Error performing c_post_search task', {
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
