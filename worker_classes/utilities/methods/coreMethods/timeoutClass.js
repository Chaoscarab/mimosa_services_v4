 const config = require('@config');

 function formatDuration(ms) {
    const totalSeconds = Math.floor(ms / 1000);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    const parts = [];
    if (hours > 0) parts.push(`${hours}h`);
    if (minutes > 0) parts.push(`${minutes}m`);
    parts.push(`${seconds}s`);
    return parts.join(' ');
}

 class TimeoutClass {
    constructor(logger, notifyFn) {
        this.logger = logger;
        this.notifyFn = notifyFn || null;
        this.promise = null;
        this.resolveProcessor = null;
        this.rejectProcessor = null;
        this.timeoutLength = null;
        this.timeoutId = null;
        this.isResolved = false;
    }

    createProcessorPromise(timeoutMin, timeoutMax) {
        const startTime = Date.now();
        const startTimeString = new Date(startTime).toISOString();
        
        if(config.dev && config.dev.timeOutOverride){
            this.logger.info('Timeout override active - reducing delays', { 
                original: `${timeoutMin}-${timeoutMax}ms`,
                override: '1000-10000ms'
            });
            timeoutMin = timeoutMin / 1000;
            timeoutMax = timeoutMax / 1000;
        }
        this.isResolved = false;
        this.promise = new Promise((resolve, reject) => {
            this.resolveProcessor = resolve;
            this.rejectProcessor = reject;
            
            // If timeout is specified, set up the timeout
            if (timeoutMin !== null && timeoutMax !== null) {
                // Gaussian-like distribution (central limit theorem: sum of 3 uniforms)
                // Clusters delays around midpoint with occasional outliers
                const gaussian = (Math.random() + Math.random() + Math.random()) / 3;
                let delay = Math.floor(timeoutMin + gaussian * (timeoutMax - timeoutMin));
                delay = Math.max(timeoutMin, Math.min(timeoutMax, delay));
                this.timeoutLength = delay;
                const formattedDelay = delay < 1000 ? `${delay}ms` : `${(delay/1000).toFixed(2)}s`;
                const expectedCompletionTime = new Date(startTime + delay).toISOString();
                this.logger.info(`TimeoutHandler: Creating timeout - WILL WAIT ${formattedDelay}`, {
                    delay: delay,
                    formatted: formattedDelay,
                    range: `${timeoutMin}-${timeoutMax}ms`,
                    startTime: startTimeString,
                    expectedCompletionTime: expectedCompletionTime,
                    note: `Promise will resolve at approximately ${expectedCompletionTime}`
                });
                if (this.notifyFn) {
                    this.notifyFn(`Waiting ${formatDuration(delay)}`);
                }
                this.timeoutId = setTimeout(() => {
                    if (!this.isResolved) {
                        const actualDuration = Date.now() - startTime;
                        this.isResolved = true;
                        this.logger.info(`TimeoutHandler: Timeout completed - waited ${(actualDuration/1000).toFixed(2)}s`, {
                            expected: delay,
                            actual: actualDuration,
                            difference: actualDuration - delay,
                            completedAt: new Date().toISOString()
                        });
                        resolve('complete');
                    }
                }, delay);
            }
        });
        return this.promise;
    }

    resolveProcessorPromise(value) {
        if (this.resolveProcessor) {
            if (!this.isResolved) {
                this.isResolved = true;
                this._clearTimeout();
                this.resolveProcessor(value);
            } else {
                this.logger.warn('Promise already resolved');
            }
        } else {
            this.logger.warn('No resolveProcessor to call');
            throw new Error('No resolveProcessor to call');
        }
    }

    rejectProcessorPromise(error) {
        if (this.rejectProcessor) {
            if (!this.isResolved) {
                this.isResolved = true;
                this._clearTimeout();
                this.rejectProcessor(error);
            } else {
                this.logger.warn('Promise already resolved');
            }
        } else {
            this.logger.warn('No rejectProcessor to call');
            throw new Error('No rejectProcessor to call');
        }
    }

    // Resolve early with 'interrupted' status
    interrupt() {
        if (!this.isResolved) {
            this.isResolved = true;
            this._clearTimeout();
            if (this.resolveProcessor) {
                this.logger.info('TimeoutHandler: Timeout interrupted', {
                    originalTimeout: this.timeoutLength
                });
                this.resolveProcessor('interrupted');
            } else {
                this.logger.warn('TimeoutHandler: No resolveProcessor to call for interrupt');
                throw new Error('No resolveProcessor to call for interrupt');
            }
        } else {
            // Promise already resolved - this is normal for race conditions
            this.logger.debug('TimeoutHandler: Promise already resolved, interrupt skipped');
        }
    }

    // Reject the promise with an error
    reject(error) {
        this.rejectProcessorPromise(error);
    }

    // Clear the timeout if it exists
    _clearTimeout() {
        if (this.timeoutId !== null) {
            this.logger.debug('TimeoutHandler: Clearing timeout', {
                timeoutId: this.timeoutId,
                timeoutLength: this.timeoutLength
            });
            clearTimeout(this.timeoutId);
            this.timeoutId = null;
        }
    }
}

module.exports = { TimeoutClass }