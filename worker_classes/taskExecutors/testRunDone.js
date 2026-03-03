const { parentPort } = require('worker_threads');

/**
 * Test Run Done executor - signals completion of test simulation
 */
async function execute(task, processor) {
    processor.logger.info('Test run complete, notifying manager', {
        testId: processor.testId,
        testDate: processor.date
    });
    
    parentPort.postMessage({
        type: "test_run_done",
        workerId: processor.id,
        testId: processor.testId,
        simDate: Date.now()
    });
}

module.exports = { execute };
