 class PromiseClass {
    constructor(logger) {
        this.logger = logger;
        this.promise = null;
        this.resolveProcessor = null;
        this.rejectProcessor = null;
    }
 
    createProcessorPromise() {
        this.taskProcessor = new Promise((resolve, reject) => {
            this.resolveProcessor = resolve;
            this.rejectProcessor = reject;
        });
        return this.taskProcessor;
    }

    resolveProcessorPromise(value) {
        if (this.resolveProcessor) {
            this.resolveProcessor(value);
        }else{
            this.logger.warn('No resolveProcessor to call');
            throw new Error('No resolveProcessor to call');
        }
    }

     rejectProcessorPromise(error) {
        if (this.rejectProcessor) {
            this.rejectProcessor(error);
        }else{
            this.logger.warn('No rejectProcessor to call');
            throw new Error('No rejectProcessor to call');
        }
    }
}

module.exports = { PromiseClass }