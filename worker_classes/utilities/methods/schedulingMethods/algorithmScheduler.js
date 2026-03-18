
let config;
try {
    config = require('@config');
} catch {
    console.warn('Config not found, using mock config for testing');
    config = {
        tranch: {
            maxLength: 150, // 150 minutes
            maxCount: 5     // 5 tranches per day
        }
    };
}
async function alogorithemScheduler(apiID, delayMin, delayMax, dayOfWeekOverride = null, usageOverride = null){ 
    //console.log(`Running alogorithemScheduler for ${apiID} with delayMin: ${delayMin}, delayMax: ${delayMax}`);
    
    try{
        const options = usageOverride ? usageOverride : {limit_set_week: null, limit_set_day: null,limit_week: 200, limit_day: 80, calls_made_week: 0, calls_made_day: 0}
        
        // Find the API config to get authoritative limit values
        const apiConfig = config.APIs?.find(api => api.label === apiID);
        
        const usage = {
            // Prefer config values over database values for limits
            limit_week: options.limit_set_week ? options.limit_set_week : (apiConfig?.limit_week ?? options.limit_week),
            limit_day: options.limit_set_day ? options.limit_set_day : (apiConfig?.limit_day ?? options.limit_day),
            calls_made_week: options.calls_made_week,
            calls_made_day: options.calls_made_day,
        };
        
        // Log if we're using config override
        if (apiConfig && (apiConfig.limit_week !== options.limit_week || apiConfig.limit_day !== options.limit_day)) {
            this.logger.info(`Using config limits for ${apiID}: day=${apiConfig.limit_day} (db: ${options.limit_day}), week=${apiConfig.limit_week} (db: ${options.limit_week})`);
        }
        
        const date = new Date();
        let dayOfWeek = dayOfWeekOverride ? dayOfWeekOverride : date.getDay();
        
        if(dayOfWeek === 0){
            this.logger.info(`Sunday - start_week_cleanup scheduled`);
            
            let callsArr = [[{type: "start_week_cleanup", calls: 1}]];
            
            if(this.testId && config.dev.timeOutOverride){
                callsArr.push([{type: "test_run_done", calls: 1}]);
                this.logger.info(`Added test_run_done after start_week_cleanup for test worker`);
            }

            return {callsArr: callsArr, totalCalls: 1, totalTranches: callsArr.length}
        }

        if(dayOfWeek > 5){ 
            // Saturday (6): small chance of a light session
            if (dayOfWeek === 6 && Math.random() < (config.tranch.weekendChance || 0.08)) {
                const weekendMax = Math.ceil(usage.limit_day * (config.tranch.weekendMaxPercent || 0.15));
                const weekendCalls = Math.max(1, Math.floor(Math.random() * weekendMax) + 1);
                this.logger.info(`Saturday light session: scheduling ${weekendCalls} calls (max ${weekendMax})`);
                // Fall through to normal scheduling with reduced quota
                // We'll use weekendCalls as both min and max
                let callsArr = [[{type: apiID, calls: weekendCalls}]];
                
                if(this.testId && config.dev.timeOutOverride){
                    callsArr.push([{type: "test_run_done", calls: 1}]);
                }
                
                return {callsArr: callsArr, totalCalls: weekendCalls, totalTranches: 1};
            }
            
            this.logger.info(`Weekend day ${dayOfWeek} - no tasks scheduled`);
            
            let callsArr = [];
            let totalCalls = 0;
            if(this.testId && config.dev.timeOutOverride){
                callsArr = [[{type: "test_run_done", calls: 1}]];
                totalCalls = 1;
                this.logger.info(`Added test_run_done for weekend (no other tasks)`);
            } else {
                callsArr = [[]];
            }

            return {callsArr: callsArr, totalCalls: totalCalls, totalTranches: callsArr.length}

        }



        const daysRemaining = Math.max(1, 6 - dayOfWeek);
        const remainingWeeklyQuota = usage.limit_week - usage.calls_made_week;
        const remainingDailyQuota = usage.limit_day - usage.calls_made_day;
        
        // Log current state for debugging
        this.logger.info(`Scheduler state: Day ${dayOfWeek}, Daily: ${usage.calls_made_day}/${usage.limit_day}, Weekly: ${usage.calls_made_week}/${usage.limit_week}, Remaining: ${remainingDailyQuota} daily, ${remainingWeeklyQuota} weekly`);
        
        // Calculate the absolute maximum we can schedule today (hard limit)
        const todaysMax = Math.min(remainingDailyQuota, remainingWeeklyQuota);
        
        // Check if we have any quota left
        if(todaysMax <= 0) {
            this.logger.info(`No quota remaining (daily: ${remainingDailyQuota}, weekly: ${remainingWeeklyQuota})`);
            return {callsArr: [], totalCalls: 0, totalTranches: 0};
        }
        
        // Calculate target for weekly goal
        const weeklyProgress = usage.calls_made_week / usage.limit_week;
        const expectedProgress = (dayOfWeek - 1) / 5; // Expected progress by end of yesterday
        
        // Calculate minimum needed to stay on track (but never exceed todaysMax)
        let minimumForWeeklyTarget = Math.ceil(remainingWeeklyQuota / daysRemaining);
        minimumForWeeklyTarget = Math.min(minimumForWeeklyTarget, todaysMax); // Cannot exceed max
        
        // Calculate today's minimum (also bounded by todaysMax)
        let todaysMinimum = Math.min(minimumForWeeklyTarget, todaysMax);
        
        // Adjust minimum if behind schedule (but still respect todaysMax)
        if (weeklyProgress < expectedProgress * 0.9 && todaysMinimum < todaysMax) {
            // Try to catch up, but only within available quota
            const catchUpBoost = Math.min(
                Math.ceil(todaysMinimum * 0.2), // 20% boost
                todaysMax - todaysMinimum // Available headroom
            );
            todaysMinimum = todaysMinimum + catchUpBoost;
            this.logger.info(`Behind schedule (${(weeklyProgress * 100).toFixed(1)}% vs ${(expectedProgress * 100).toFixed(1)}%) - boosting minimum by ${catchUpBoost} to ${todaysMinimum}`);
        }
        
        // Enhanced skip chance calculation (only if ahead of schedule)
        let skipChance = 0;
        if (weeklyProgress > expectedProgress * 1.1) {
            const minNeeded = Math.ceil(remainingWeeklyQuota / daysRemaining);
            if (minNeeded < remainingDailyQuota * 0.5) {
                skipChance = 0.15; // Max 15% skip chance when well ahead
            }
        }
        
        // Special case: Friday - catch up but cap at fridayMaxMultiplier × daily limit
        if (dayOfWeek === 5 && remainingWeeklyQuota > 0) {
            skipChance = 0; // Never skip Friday
            const fridayCap = Math.ceil(usage.limit_day * (config.tranch.fridayMaxMultiplier || 1.5));
            todaysMinimum = Math.min(todaysMax, fridayCap);
            this.logger.info(`Friday - capped minimum at ${todaysMinimum} (cap: ${fridayCap}, max: ${todaysMax})`);
        }

        let randomNum = Math.random();
        if(randomNum < skipChance){
            this.logger.info(`Skipping today (ahead of schedule, skip chance: ${(skipChance * 100).toFixed(1)}%)`);
            return {callsArr: [], totalCalls: 0, totalTranches: 0};
        }

        // Schedule calls for today (always between todaysMinimum and todaysMax)
        let callsScheduledForDay;
        if (todaysMinimum >= todaysMax) {
            // No range, use max
            callsScheduledForDay = todaysMax;
        } else {
            // Random between min and max (both are safe, bounded by weekly/daily limits)
            callsScheduledForDay = Math.floor(Math.random() * (todaysMax - todaysMinimum + 1)) + todaysMinimum;
        }
        
        this.logger.info(`Scheduling ${callsScheduledForDay} calls today (range: ${todaysMinimum}-${todaysMax})`);
        
        // Rest of your code stays the same...
        const tranchDurationMs = config.tranch.maxLength * 60 * 1000;
        const averageDelayMs = (delayMin + delayMax) / 2;
        const maxCallsPerTranch = Math.floor(tranchDurationMs / averageDelayMs);
        
        this.logger.info(`Tranch calculation: duration=${config.tranch.maxLength}min, avgDelay=${averageDelayMs}ms, maxCallsPerTranch=${maxCallsPerTranch}`);

        const minTranches = Math.ceil(callsScheduledForDay / maxCallsPerTranch);
        const maxTranches = Math.min(config.tranch.maxCount, callsScheduledForDay);
        

        let callsArr = [];
        let callsScheduled = 0;
        let tranchesScheduled = 0;
        
        let tranchesAlloted = Math.min(
            config.tranch.maxCount,
            Math.max(minTranches, Math.floor(Math.random() * (maxTranches - minTranches + 1)) + minTranches)
        );

        // End-time boundary: reduce tranches if they'd run past endTime
        if (config.tranch.endTime) {
            const timezone = process.env.DAILY_PROCESS_TIMEZONE || 'America/New_York';
            const now = new Date();
            const localTimeString = now.toLocaleString('en-US', { timeZone: timezone, hour12: false, hour: '2-digit', minute: '2-digit' });
            const [currentHour, currentMinute] = localTimeString.split(':').map(Number);
            const [endHour, endMinute] = config.tranch.endTime.split(':').map(Number);
            
            const currentTimeMinutes = currentHour * 60 + currentMinute;
            const endTimeMinutes = endHour * 60 + endMinute;
            const remainingMinutes = endTimeMinutes - currentTimeMinutes;
            
            if (remainingMinutes <= 0) {
                this.logger.info(`Past end time ${config.tranch.endTime} (${timezone}) - no tasks scheduled`);
                return {callsArr: [], totalCalls: 0, totalTranches: 0};
            }
            
            // Estimate time per tranch: maxLength + average inter-tranch sleep
            const avgSleepMinutes = ((config.tranch.sleepLengthMin + config.tranch.sleepLengthMax) / 2) / 60000;
            const timePerTranch = config.tranch.maxLength + avgSleepMinutes;
            const maxFittingTranches = Math.max(1, Math.floor(remainingMinutes / timePerTranch));
            
            if (maxFittingTranches < tranchesAlloted) {
                this.logger.info(`End-time boundary: reducing tranches from ${tranchesAlloted} to ${maxFittingTranches} to finish before ${config.tranch.endTime}`);
                tranchesAlloted = maxFittingTranches;
            }
        }

        this.logger.info(`Tranches: alloted=${tranchesAlloted}, min=${minTranches}, max=${maxTranches}, callsScheduledForDay=${callsScheduledForDay}`);



        for(let i = 0; i < config.tranch.maxCount; i++){
            const callsRemaining = callsScheduledForDay - callsScheduled;
            const tranchesRemaining = tranchesAlloted - tranchesScheduled;
            const slotsRemaining = config.tranch.maxCount - i;
            
            this.logger.debug(`Tranch ${i}: callsRemaining=${callsRemaining}, tranchesRemaining=${tranchesRemaining}, slotsRemaining=${slotsRemaining}, callsScheduled=${callsScheduled}, tranchesScheduled=${tranchesScheduled}`);
            
            if(tranchesRemaining <= 0 || callsRemaining <= 0){
                callsArr.push([]); // Empty array for skipped tranche
                this.logger.debug(`Tranch ${i}: Skipped (no tranches or calls remaining)`);
                continue;
            }

            const minTranchesNeededForRemainingCalls = Math.ceil(callsRemaining / maxCallsPerTranch);
            // Use slotsRemaining (not tranchesRemaining) to calculate skip probability
            // so we never skip more slots than we can afford
            const maxSkippableSlots = Math.max(0, slotsRemaining - tranchesRemaining);
            const skipProbability = slotsRemaining > 0 ? maxSkippableSlots / slotsRemaining : 0;
            

            let randomNum = Math.random();
            this.logger.debug(`Tranch ${i}: skipProb=${skipProbability}, random=${randomNum}, maxSkippableSlots=${maxSkippableSlots}`);
            
            if(randomNum < skipProbability && maxSkippableSlots > 0){
                callsArr.push([]); // Empty array for skipped tranche
                this.logger.debug(`Tranch ${i}: Randomly skipped`);
                continue;
            }

            let messageMin, messageMax;
            
            if(callsRemaining <= 0) {
                messageMin = messageMax = 0;
            } else {
                const avgCallsNeededPerRemainingTranche = Math.ceil(callsRemaining / tranchesRemaining);
                messageMin = Math.max(0, avgCallsNeededPerRemainingTranche);
                // Cap max at 1.5x the fair share to prevent early tranches from hogging calls
                messageMax = Math.min(maxCallsPerTranch, callsRemaining, Math.ceil(avgCallsNeededPerRemainingTranche * 1.5));
                messageMin = Math.min(messageMin, messageMax);
            }



            if(messageMax > 0) {
                let callsThisTranch = Math.floor(Math.random() * (messageMax - messageMin + 1)) + messageMin;
                this.logger.debug(`Tranch ${i}: Scheduling ${callsThisTranch} calls (min=${messageMin}, max=${messageMax})`);
                callsArr.push([{type: apiID, calls: callsThisTranch}]); // Wrap object in array
                callsScheduled += callsThisTranch;
                tranchesScheduled++;
            } else {
                this.logger.debug(`Tranch ${i}: messageMax=0, skipping`);
                callsArr.push([]); // Empty array for skipped tranche
            }
        }
        
        // Check if current time is before start time (e.g., "08:00")
        if(config.tranch.startTime) {
            const now = new Date();
            
            // Convert to configured timezone (America/New_York)
            const timezone = process.env.DAILY_PROCESS_TIMEZONE || 'America/New_York';
            const localTimeString = now.toLocaleString('en-US', { 
                timeZone: timezone, 
                hour12: false,
                hour: '2-digit',
                minute: '2-digit'
            });
            
            const [currentHour, currentMinute] = localTimeString.split(':').map(Number);
            const [startHour, startMinute] = config.tranch.startTime.split(':').map(Number);
            
            const currentTimeInMinutes = currentHour * 60 + currentMinute;
            const startTimeInMinutes = startHour * 60 + startMinute;
            
            if(currentTimeInMinutes < startTimeInMinutes){
                const waitTimeMs = (startTimeInMinutes - currentTimeInMinutes) * 60 * 1000
                this.logger.info(`Current time ${currentHour}:${currentMinute} (${timezone}) is before start time ${config.tranch.startTime}, adding wake_up task`);
                callsArr[0].push({type: "wake_up", calls: 1, waiting: waitTimeMs});
            }
        }

        if(this.testId && config.dev.timeOutOverride){
            let lastParentIndex = callsArr.length - 1;
            if(lastParentIndex >= 0){
                // Add test_run_done job to the end of the last tranche
                callsArr[lastParentIndex].push({type: "test_run_done", calls: 1});
                this.logger.info(`Added test_run_done job to end of last tranche for test run`);
            }
        }
        this.logger.info(`Scheduled ${callsScheduled} calls in ${tranchesScheduled} tranches for worker: ${JSON.stringify({callsArr: callsArr, totalCalls: callsScheduled, totalTranches: tranchesScheduled})}`);
        return {callsArr: callsArr, totalCalls: callsScheduled, totalTranches: tranchesScheduled};
        
    }catch(e){
        this.logger.info('Error in algorithmScheduler:', e);
        throw e;
    }
}

// FIX: Properly track weekly usage between days
// Uncomment to test scheduler
/* async function testScheduler(){
    let limit_week = 180
    let usage = {limit_week: limit_week, limit_day: 80, calls_made_week: 0, calls_made_day: 0};
    
    console.log('\n=== WEEKLY SIMULATION ===');
    
    // Monday
    usage.calls_made_day = 0; // Reset daily counter
    let monday = await alogorithemScheduler("connectionRequests", 60000, 600000, 1, usage); // Pass usage directly, not spread
    usage.calls_made_week += monday.totalCalls;
   
    usage.limit_week = Math.floor(Math.random() * 10) + limit_week; // 10% chance to increase weekly limit
    
    // Tuesday  
    usage.calls_made_day = 0; // Reset daily counter
    let tuesday = await alogorithemScheduler("connectionRequests", 60000, 600000, 2, usage); // Pass usage directly
    usage.calls_made_week += tuesday.totalCalls;
   
    // Wednesday
    usage.calls_made_day = 0; // Reset daily counter  
    let wednesday = await alogorithemScheduler("connectionRequests", 60000, 600000, 3, usage); // Pass usage directly
    usage.calls_made_week += wednesday.totalCalls;
   
    // Thursday
    usage.calls_made_day = 0; // Reset daily counter
    let thursday = await alogorithemScheduler("connectionRequests", 60000, 600000, 4, usage); // Pass usage directly
    usage.calls_made_week += thursday.totalCalls;
  
    // Friday
    usage.calls_made_day = 0; // Reset daily counter
    let friday = await alogorithemScheduler("connectionRequests", 60000, 600000, 5, usage); // Pass usage directly
    usage.calls_made_week += friday.totalCalls;

    // Weekend (should return empty)
    let saturday = await alogorithemScheduler("connectionRequests", 60000, 600000, 6, usage);
    let sunday = await alogorithemScheduler("connectionRequests", 60000, 600000, 0, usage);

    console.log("\n=== RESULTS ===");
    console.log("Monday:", monday);
    console.log("Tuesday:", tuesday);  
    console.log("Wednesday:", wednesday);
    console.log("Thursday:", thursday);
    console.log("Friday:", friday);
    console.log("Saturday:", saturday);
    console.log("Sunday:", sunday);
    
    const totalWeeklyCalls = monday.totalCalls + tuesday.totalCalls + wednesday.totalCalls + thursday.totalCalls + friday.totalCalls;
    console.log(`\nTotal weekly calls: ${totalWeeklyCalls}/${usage.limit_week}`);
    console.log("Final usage:", {limit_week: usage.limit_week, calls_made_week: usage.calls_made_week});
}

//for(let i = 0 ; i < 25; i++){
//     testScheduler();
//}
*/


module.exports = {alogorithemScheduler};