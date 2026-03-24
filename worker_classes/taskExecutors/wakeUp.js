/**
 * Wake Up executor - handles resuming from sleep/wait states
 */
async function execute(task, processor) {
    const taskId = task.id || `wakeup-${Date.now()}`;
    
    processor.currentTask = task;
    let result = await processor.wakeup(task.waiting);
    
    if (!result.success) {
        processor.scheduledTasks.unshift([task]);
        processor.currentTask = null;
        processor.logger.info('Wake up interrupted, re-adding to the front of the queue', { taskId });
        return;
    } else {
        processor.currentTask = null;
    }
}

module.exports = { execute };
