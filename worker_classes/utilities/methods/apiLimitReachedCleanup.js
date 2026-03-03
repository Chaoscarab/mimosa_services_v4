

// @ts-ignore TS80002
function apiLimitReachedCleanup(type) {
    // scheduledTasks is a 2D array (batches of tasks)
    // Filter tasks within each batch, not the batches themselves
    let cleanedBatches = this.scheduledTasks.map(batch => {
        if (!Array.isArray(batch)) return batch;
        return batch.filter(task => task.type !== type);
    });
    
    // Clear current task if it matches the type
    if (this.currentTask && this.currentTask.type === type) {
        this.currentTask = null;
    }
    
    this.scheduledTasks = cleanedBatches;
    this.logger.info(`API limit reached for ${type}. Cleaned up current and scheduled tasks of this type.`);

    return;
}

module.exports = { apiLimitReachedCleanup };