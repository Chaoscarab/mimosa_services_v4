const config = require('@config');

async function sleep(type) {
    // Create the timeout promise based on sleep type
    let promise;
    switch(type){
        case 'long_sleep': 
            promise = this.timeoutHandler.createProcessorPromise(config.tranch.sleepLengthMin, config.tranch.sleepLengthMax);
            break;
        case 'short_sleep': 
            promise = this.timeoutHandler.createProcessorPromise(config.tranch.shortSleepLengthMin, config.tranch.shortSleepLengthMax);
            break;
        default:
            this.logger.warn(`Unknown sleep type: ${type}, defaulting to short sleep`);
            promise = this.timeoutHandler.createProcessorPromise(config.tranch.shortSleepLengthMin, config.tranch.shortSleepLengthMax);
            break;
    }

    //track time for sleep
    const now = Date.now();
    this.logger.info(`Initiating ${type} for worker at time: ${now}`);
    this.sendNotification(`Starting sleep time of ${this.timeoutHandler.timeoutLength / 1000} seconds`);
    this.currentTask = {type: `${type}`, length: this.timeoutHandler.timeoutLength};
    
    // Await the promise
    let result = await promise;
    
    if(result === 'interrupted'){
        // Don't reschedule when interrupted - interrupt_sleep means cancel, not reschedule
        // The currentTask is already cleared by the interrupt handler
        this.logger.info(`Interrupted sleep time at time: ${Date.now() - now}ms`);
        this.sendNotification('worker sleep interrupted - continuing with next batch');
        return 
    } else {
        this.sendNotification(`Completed sleep time of ${Date.now() - now}ms`);
        this.logger.info(`Completed sleep time of ${Date.now() - now}ms`);
        this.currentTask = null;
        return
    }
}

module.exports = {sleep}