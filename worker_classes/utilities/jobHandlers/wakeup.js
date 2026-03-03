const config = require('@config');

async function wakeup (waitDuration) {

        //sleep for 8 +/- 1 hours then start task processing, if interrupted, compare current time to start time and if time < 1 hour 
    if(config.tranch.startTime) {
        const now = new Date();
        const currentHour = now.getHours();
        const currentMinute = now.getMinutes();
        
        // Current time in milliseconds from midnight
        const currentTime = (currentHour * 60 + currentMinute) * 60 * 1000; // in milliseconds

        const thirtyMinutes = config.tranch.startRange * 60 * 1000;

        // If wait duration is less than 30 minutes, wake up immediately
        if(waitDuration <= thirtyMinutes){
            this.logger.info('waking up early - wait duration is within 30 minutes')
            return { success: true, message: 'completed'};
        }

        // Calculate the actual wait times with variance
        let minTimeMin = waitDuration - thirtyMinutes;
        let minTimeMax = waitDuration + thirtyMinutes;
        
        this.logger.info(`waiting to wake at (current: ${Date.now()}) for scheduled wake duration: ${waitDuration / 1000 / 60} minutes`);
        
        let timeoutPromise = this.timeoutHandler.createProcessorPromise(minTimeMin, minTimeMax);
        let timeoutRes = await timeoutPromise;

        if(timeoutRes === 'interrupted'){
            return { success: false, message: 'interrupted'};
        }
        return { success: true, message: 'completed'};
    }
}

module.exports = {wakeup}