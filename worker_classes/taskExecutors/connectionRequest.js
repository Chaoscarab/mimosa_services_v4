/**
 * Connection Request executor - runs the single-request invite flow for action submissions
 */
async function execute(task, processor) {
    processor.currentTask = task;

    if (processor.inviteTest) {
        await processor.inviteTest();
    } else {
        processor.logger.warn('inviteTest method not available for connection_request');
    }

    processor.currentTask = null;
}

module.exports = { execute };
