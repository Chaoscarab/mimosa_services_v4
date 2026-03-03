/**
 * Start Day Cleanup executor - runs beginning-of-day maintenance
 */
async function execute(task, processor) {
    processor.currentTask = task;
    await processor.startDayCleanup();
    processor.logger.info('Daily cleanup completed');
    processor.currentTask = null;
}

module.exports = { execute };
