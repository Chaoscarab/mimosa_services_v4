const { parentPort } = require('worker_threads');

/**
 * LinkedIn People Search executor - comprehensive Sales Navigator people search
 */
async function execute(task, processor) {
    try {
        processor.logger.info('Executing LinkedIn people search', {
            taskId: task.id,
            searchName: task.input.searchParams?.name || 'unnamed',
            paramCount: Object.keys(task.input.searchParams || {}).length
        });
        
        const result = await processor.snPeopleSearch(task.input);
        
        processor.logger.info('LinkedIn people search completed successfully', {
            taskId: task.id,
            resultType: typeof result,
            hasResults: !!result?.results,
            resultCount: result?.results?.length || 0
        });
        
        parentPort.postMessage({
            type: "taskComplete",
            taskId: task.id,
            data: result
        });
    } catch (e) {
        processor.logger.error('Error performing sn_people_search task', {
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
