const { remainingCheck } = require('../../jobHandlers/jobUtilities/remainingCheck');

/**
 * Checks if a given API has unused daily/weekly capacity, estimates remaining
 * time available in the existing schedule, then calls the algorithm scheduler
 * to produce a task array that can be merged into the current taskSchedule.
 *
 * @param {string} apiLabel - The API label to check (e.g. 'LINKEDIN_CLASSIC_PEOPLE_SEARCH')
 * @param {string} taskType - The task type string to assign to generated tasks (e.g. 'post_engagement')
 * @param {Array} apis - Array of API limit objects from sqlite (getApiLimitsByAccount)
 * @param {Array} currentTaskSchedule - The current task schedule (array of tranche arrays)
 * @returns {Object} { canSchedule: boolean, schedule: Array, totalCalls: number, reason?: string }
 */
async function checkLimitAndSchedule(apiLabel, taskType, apis, currentTaskSchedule) {
    const api = apis.find(a => a.api_label === apiLabel);
    if (!api) {
        this.logger.warn(`No API method found for label: ${apiLabel} - cannot schedule ${taskType}`);
        return { canSchedule: false, schedule: [], totalCalls: 0, reason: `No API method found for ${apiLabel}` };
    }

    const apiCheck = remainingCheck(api);
    if (!apiCheck.canCall) {
        this.logger.info(`API limits prevent scheduling ${taskType}`, { apiLabel, checkResult: apiCheck });
        return { canSchedule: false, schedule: [], totalCalls: 0, reason: apiCheck.reason || 'API limits exceeded' };
    }

    // Estimate how many calls are already scheduled across all tranches
    let existingScheduledCalls = 0;
    if (currentTaskSchedule && currentTaskSchedule.length > 0) {
        for (const tranche of currentTaskSchedule) {
            for (const task of tranche) {
                existingScheduledCalls += (task.calls || 1);
            }
        }
    }

    this.logger.info(`checkLimitAndSchedule: existing scheduled calls = ${existingScheduledCalls}`, {
        apiLabel,
        taskType,
        limitDay: api.limit_day,
        callsMadeDay: api.calls_made_day,
        limitWeek: api.limit_week,
        callsMadeWeek: api.calls_made_week,
        existingScheduledCalls
    });

    const algRes = await this.alogorithemScheduler(api.api_label, api.delay_min, api.delay_max, null, {
        limit_set_week: api.limit_set_week,
        limit_set_day: api.limit_set_day,
        limit_week: api.limit_week,
        limit_day: api.limit_day,
        calls_made_week: api.calls_made_week,
        calls_made_day: api.calls_made_day
    });

    this.logger.info(`AlgorithmScheduler result for ${taskType}`, {
        totalCalls: algRes.totalCalls,
        totalTranches: algRes.totalTranches,
        callsArrLength: algRes.callsArr?.length || 0
    });

    if (algRes.totalCalls === 0) {
        return { canSchedule: false, schedule: [], totalCalls: 0, reason: 'Algorithm scheduler returned zero calls' };
    }

    // Relabel tasks from apiLabel to the desired taskType
    // Preserve control tasks (wake_up, start_week_cleanup, test_run_done)
    const CONTROL_TASKS = new Set(['wake_up', 'start_week_cleanup', 'test_run_done']);
    const relabeledArr = algRes.callsArr.map(tranche =>
        tranche.map(task => CONTROL_TASKS.has(task.type) ? task : { ...task, type: taskType })
    );

    return {
        canSchedule: true,
        schedule: relabeledArr,
        totalCalls: algRes.totalCalls,
        totalTranches: algRes.totalTranches
    };
}

/**
 * Merges a new schedule into the existing taskSchedule (array of tranche arrays).
 * @param {Array} taskSchedule - Existing schedule to merge into
 * @param {Array} newSchedule - New schedule to merge in
 * @returns {Array} The merged taskSchedule
 */
function mergeSchedules(taskSchedule, newSchedule) {
    if (taskSchedule.length === 0) {
        return newSchedule;
    }
    newSchedule.forEach((tranche, index) => {
        if (index < taskSchedule.length) {
            // Filter out wake_up tasks that already exist in the target tranche
            // to prevent duplicate wake_ups from independent scheduler calls
            const filtered = tranche.filter(t =>
                t.type !== 'wake_up' || !taskSchedule[index].some(existing => existing.type === 'wake_up')
            );
            taskSchedule[index].push(...filtered);
        } else {
            taskSchedule.push(tranche);
        }
    });
    return taskSchedule;
}

module.exports = { checkLimitAndSchedule, mergeSchedules };
