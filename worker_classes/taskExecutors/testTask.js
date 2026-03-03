/**
 * Test Task executor - for 4-week simulation testing
 */
async function execute(task, processor) {
    processor.currentTask = task;
    await processor.testJob();
}

module.exports = { execute };
