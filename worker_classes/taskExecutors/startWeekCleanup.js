/**
 * Start Week Cleanup executor - runs beginning-of-week maintenance
 */
async function execute(task, processor) {
    processor.currentTask = task;
    await processor.startWeekCleanup();
    processor.logger.info('Weekly cleanup completed - Monday will skip apiCleanup');
    processor.currentTask = null;
}

module.exports = { execute };
