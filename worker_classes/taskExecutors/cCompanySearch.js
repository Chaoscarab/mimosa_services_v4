const { parentPort } = require('worker_threads');

/**
 * Classic Company Search executor - searches LinkedIn companies via Unipile classic API
 */
async function execute(task, processor) {
    try {
        processor.logger.info('Executing classic company search', {
            taskId: task.id,
            searchName: task.input.searchParams?.name || 'unnamed',
            paramCount: Object.keys(task.input.searchParams || {}).length
        });

        const result = await processor.cCompanySearch(task.input);

        processor.logger.info('Classic company search completed successfully', {
            taskId: task.id,
            resultCount: result?.results?.length || 0
        });

        parentPort.postMessage({
            type: "taskComplete",
            taskId: task.id,
            data: result
        });
    } catch (e) {
        processor.logger.error('Error performing c_company_search task', {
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
