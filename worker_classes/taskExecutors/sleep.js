/**
 * Sleep executor - for testing and timing delays
 */
async function execute(task, processor) {
    const taskId = task.id || `sleep-${Date.now()}`;
    
    processor.logger.info(`Starting ${task.type} for ${task.input.length}ms`, { taskId });
    await processor.sleep(task.input.length);
}

module.exports = { execute };
