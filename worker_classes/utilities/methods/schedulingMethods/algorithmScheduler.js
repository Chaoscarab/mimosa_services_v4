
/**
 * algorithmScheduler (Beta) — Unified multi-task scheduler
 * 
 * Instead of scheduling one API at a time, this scheduler receives ALL active
 * task types simultaneously and fills tranches with a mixed set of tasks.
 * 
 * Design:
 *   1. Compute day-of-week skip chance using aggregate weekly progress
 *   2. Determine how many calls to schedule today per task type
 *   3. Calculate the working time window (startTime → endTime minus wake_up delay)
 *   4. Distribute ALL task types across tranches, interleaving them randomly
 *   5. Return a single unified schedule (array of tranche arrays)
 * 
 * Each tranche is a mixed bag of tasks from different APIs, ordered randomly.
 * The output format is identical to the old scheduler: 
 *   { callsArr: Array<Array<{type, calls, ...}>>, totalCalls, totalTranches }
 * 
 * This function is called with `this` bound to the worker instance.
 */

let config;
try {
    config = require('@config');
} catch {
    config = {
        tranch: {
            maxLength: 150,
            maxCount: 5,
            startTime: '08:00',
            endTime: '19:00',
            sleepLengthMin: 3600000,
            sleepLengthMax: 10800000,
            weekendChance: 0.08,
            weekendMaxPercent: 0.15,
            fridayMaxMultiplier: 1.5,
            earlyExitThreshold: 0.80,
            earlyExitChance: 0.12,
        },
        APIs: []
    };
}

const { dailySkipChanceCalculator, DAY_WEIGHTS } = require('./dailySkipChanceCalculator');

/**
 * @param {Array<Object>} taskInputs - Array of task descriptors:
 *   {
 *     apiLabel: string,           // e.g. 'LINKEDIN_SALES_NAVIGATOR_MESSAGE'
 *     taskType: string,           // task type string for the schedule, e.g. 'INVITE_CLEANUP' or 'post_engagement'
 *     delayMin: number,           // ms
 *     delayMax: number,           // ms
 *     limitDay: number,
 *     limitWeek: number,
 *     callsMadeDay: number,
 *     callsMadeWeek: number,
 *     weekConstrained: boolean,   // whether weekly limit is meaningful for pacing
 *   }
 * @param {number|null} dayOfWeekOverride - For testing: override day of week (0=Sun)
 * @returns {{ callsArr: Array<Array<Object>>, totalCalls: number, totalTranches: number }}
 */
async function algorithmSchedulerBeta(taskInputs, dayOfWeekOverride = null) {
    try {
        const date = new Date();
        const dayOfWeek = dayOfWeekOverride !== null ? dayOfWeekOverride : date.getDay();

        // ── Sunday: cleanup only ────────────────────────────────────────
        if (dayOfWeek === 0) {
            this.logger.info('Sunday — scheduling start_week_cleanup only');
            const callsArr = [[{ type: 'start_week_cleanup', calls: 1 }]];
            if (this.testId && config.dev.timeOutOverride) {
                callsArr.push([{ type: 'test_run_done', calls: 1 }]);
            }
            return { callsArr, totalCalls: 1, totalTranches: callsArr.length };
        }

        // ── Weekend (Saturday): light session chance ────────────────────
        if (dayOfWeek > 5) {
            if (dayOfWeek === 6 && Math.random() < (config.tranch.weekendChance || 0.08)) {
                return this._scheduleLightWeekend(taskInputs);
            }
            this.logger.info(`Weekend day ${dayOfWeek} — no tasks scheduled`);
            const callsArr = this.testId && config.dev.timeOutOverride
                ? [[{ type: 'test_run_done', calls: 1 }]]
                : [[]];
            return { callsArr, totalCalls: 0, totalTranches: callsArr.length };
        }

        // ── Weekday: unified scheduling ─────────────────────────────────

        // 1. Compute per-type daily quotas
        const typePlans = this._computeDailyQuotas(taskInputs, dayOfWeek);

        if (typePlans.length === 0) {
            this.logger.info('No tasks to schedule today (all quotas exhausted)');
            const callsArr = this.testId && config.dev.timeOutOverride
                ? [[{ type: 'test_run_done', calls: 1 }]]
                : [];
            return { callsArr, totalCalls: 0, totalTranches: 0 };
        }

        // 2. Aggregate skip chance
        const skipInput = typePlans.map(p => ({
            apiLabel: p.apiLabel,
            limitDay: p.limitDay,
            limitWeek: p.limitWeek,
            callsMadeDay: p.callsMadeDay,
            callsMadeWeek: p.callsMadeWeek,
        }));
        const skipResult = dailySkipChanceCalculator(skipInput, dayOfWeek);
        this.logger.info(`Daily skip check`, {
            skipChance: (skipResult.skipChance * 100).toFixed(1) + '%',
            reason: skipResult.reason,
            aggregateProgress: (skipResult.aggregateProgress * 100).toFixed(1) + '%',
            expectedProgress: (skipResult.expectedProgress * 100).toFixed(1) + '%',
            dayWeight: skipResult.dayWeight,
        });

        if (Math.random() < skipResult.skipChance) {
            this.logger.info(`Skipping today (${skipResult.reason}, chance: ${(skipResult.skipChance * 100).toFixed(1)}%)`);
            return { callsArr: [], totalCalls: 0, totalTranches: 0 };
        }

        // 3. Determine working time window and max tranches
        const { maxTranches, isBeforeStart, wakeUpMs, dayFraction } = this._computeTimeWindow(dayOfWeek);
        if (maxTranches <= 0) {
            this.logger.info('Past end time — no tasks scheduled');
            return { callsArr: [], totalCalls: 0, totalTranches: 0 };
        }

        // 4. Decide how many calls per type today, scaled by remaining day fraction
        for (const plan of typePlans) {
            plan.callsToday = this._computeCallsForDay(plan, dayOfWeek, dayFraction);
        }

        const totalCallsPlanned = typePlans.reduce((s, p) => s + p.callsToday, 0);
        this.logger.info(`Planning ${totalCallsPlanned} total calls across ${typePlans.length} task types (dayFraction: ${(dayFraction * 100).toFixed(0)}%)`, {
            breakdown: typePlans.map(p => `${p.taskType}:${p.callsToday}`)
        });

        // 5. Determine how many tranches to use
        const trancheCount = this._computeTrancheCount(typePlans, maxTranches);

        // 5b. Scale down planned calls to fit actual tranche capacity
        //     dayFraction accounts for time-of-day but not sleep gaps —
        //     actual work time = trancheCount × maxLength, which can be
        //     significantly less than the remaining clock window.
        const maxLengthMs = (config.tranch.maxLength || 150) * 60 * 1000;
        const totalCapacityMs = trancheCount * maxLengthMs;
        let totalEstimatedMs = 0;
        for (const plan of typePlans) {
            const avgDelay = (plan.delayMin + plan.delayMax) / 2;
            totalEstimatedMs += plan.callsToday * avgDelay;
        }
        if (totalEstimatedMs > totalCapacityMs && totalEstimatedMs > 0) {
            const scaleFactor = totalCapacityMs / totalEstimatedMs;
            this.logger.info(`Scaling planned calls to fit tranche capacity (${(scaleFactor * 100).toFixed(0)}%)`, {
                totalEstimatedMin: (totalEstimatedMs / 60000).toFixed(0),
                totalCapacityMin: (totalCapacityMs / 60000).toFixed(0),
                trancheCount,
            });
            for (const plan of typePlans) {
                const before = plan.callsToday;
                plan.callsToday = Math.max(1, Math.round(plan.callsToday * scaleFactor));
                if (before !== plan.callsToday) {
                    this.logger.info(`${plan.taskType}: capacity-scaled ${before} → ${plan.callsToday}`);
                }
            }
        }

        // 6. Fill tranches
        const callsArr = this._fillTranches(typePlans, trancheCount);

        // 7. Inject wake_up if before start time
        if (isBeforeStart && wakeUpMs > 0 && callsArr.length > 0) {
            callsArr[0].unshift({ type: 'wake_up', calls: 1, waiting: wakeUpMs });
        }

        // 8. Append test_run_done if needed
        if (this.testId && config.dev.timeOutOverride && callsArr.length > 0) {
            callsArr[callsArr.length - 1].push({ type: 'test_run_done', calls: 1 });
        }

        // Count actual scheduled calls (after drops), not planned
        let totalCalls = 0;
        for (const tranche of callsArr) {
            for (const task of tranche) {
                if (!['wake_up', 'test_run_done', 'start_week_cleanup'].includes(task.type)) {
                    totalCalls += task.calls;
                }
            }
        }
        const activeTranches = callsArr.filter(t => t.some(task => 
            !['wake_up', 'test_run_done', 'start_week_cleanup'].includes(task.type)
        )).length;

        this.logger.info(`Unified schedule: ${totalCalls} calls in ${activeTranches} active tranches (${callsArr.length} total including spacers)`, {
            schedule: callsArr.map((t, i) => `T${i}: [${t.map(tk => `${tk.type}:${tk.calls}`).join(', ')}]`),
            planned: totalCallsPlanned,
            dropped: totalCallsPlanned - totalCalls,
        });

        return { callsArr, totalCalls, totalTranches: activeTranches };

    } catch (e) {
        this.logger.error('Error in algorithmSchedulerBeta:', e);
        throw e;
    }
}

// ─── Internal helpers (called with `this` = worker) ──────────────────────────

/**
 * Schedule a light Saturday session. Picks the highest-priority task type
 * and schedules a small number of calls in a single tranche.
 */
function _scheduleLightWeekend(taskInputs) {
    const maxPercent = config.tranch.weekendMaxPercent || 0.15;
    const activeTasks = taskInputs.filter(t => {
        const remainDay = t.limitDay - t.callsMadeDay;
        const remainWeek = t.limitWeek - t.callsMadeWeek;
        return Math.min(remainDay, remainWeek) > 0;
    });

    if (activeTasks.length === 0) {
        this.logger.info('Saturday — no tasks with remaining quota');
        return { callsArr: [[]], totalCalls: 0, totalTranches: 0 };
    }

    let totalCalls = 0;
    const tranche = [];
    for (const task of activeTasks) {
        const weekendMax = Math.ceil(task.limitDay * maxPercent);
        const available = Math.min(task.limitDay - task.callsMadeDay, task.limitWeek - task.callsMadeWeek);
        const calls = Math.max(1, Math.min(weekendMax, available, Math.floor(Math.random() * weekendMax) + 1));
        tranche.push({ type: task.taskType, calls });
        totalCalls += calls;
    }

    // Shuffle the tranche
    for (let i = tranche.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [tranche[i], tranche[j]] = [tranche[j], tranche[i]];
    }

    this.logger.info(`Saturday light session: ${totalCalls} calls`, {
        tasks: tranche.map(t => `${t.type}:${t.calls}`)
    });

    const callsArr = [tranche];
    if (this.testId && config.dev.timeOutOverride) {
        callsArr[0].push({ type: 'test_run_done', calls: 1 });
    }
    return { callsArr, totalCalls, totalTranches: 1 };
}

/**
 * Compute per-type daily quotas. Returns array of plan objects with
 * remaining daily/weekly capacity and day-weighted targets.
 */
function _computeDailyQuotas(taskInputs, dayOfWeek) {
    const plans = [];
    const dayWeight = DAY_WEIGHTS[dayOfWeek] || 1;
    const daysRemaining = Math.max(1, 6 - dayOfWeek);

    for (const input of taskInputs) {
        // Look up authoritative config limits
        const apiCfg = config.APIs?.find(a => a.label === input.apiLabel);
        const limitDay = input.limitDay || apiCfg?.limit_day || 80;
        const limitWeek = input.limitWeek || apiCfg?.limit_week || 200;
        const callsMadeDay = input.callsMadeDay || 0;
        const callsMadeWeek = input.callsMadeWeek || 0;

        const remainingDay = limitDay - callsMadeDay;
        const remainingWeek = limitWeek - callsMadeWeek;
        const todaysMax = Math.min(remainingDay, remainingWeek);

        if (todaysMax <= 0) {
            this.logger.info(`${input.taskType}: no quota remaining (day: ${remainingDay}, week: ${remainingWeek})`);
            continue;
        }

        // Minimum to stay on track: distribute remaining evenly across remaining days
        let minForWeekly = Math.ceil(remainingWeek / daysRemaining);
        minForWeekly = Math.min(minForWeekly, todaysMax);

        plans.push({
            apiLabel: input.apiLabel,
            taskType: input.taskType,
            delayMin: input.delayMin,
            delayMax: input.delayMax,
            limitDay,
            limitWeek,
            callsMadeDay,
            callsMadeWeek,
            remainingDay,
            remainingWeek,
            todaysMax,
            minForWeekly,
            weekConstrained: input.weekConstrained !== false,
            callsToday: 0, // populated later
        });
    }

    return plans;
}

/**
 * Decide how many calls to schedule today for a single task type,
 * respecting day-of-week weighting, weekly pacing, and available time.
 * @param {number} dayFraction - fraction of the working window remaining (0-1)
 */
function _computeCallsForDay(plan, dayOfWeek, dayFraction = 1) {
    const dayWeight = DAY_WEIGHTS[dayOfWeek] || 1;
    const daysRemaining = Math.max(1, 6 - dayOfWeek);

    // Weighted daily target: if this is a peak day, schedule more; if light day, less
    // Fair share = remainingWeek / daysRemaining, then scale by day weight
    const fairShare = plan.remainingWeek / daysRemaining;
    const weightedTarget = Math.round(fairShare * dayWeight);

    // Today's minimum: at least enough to stay on track
    let todaysMin = Math.min(plan.minForWeekly, plan.todaysMax);

    // Weekly progress check: boost if behind
    const weeklyProgress = plan.callsMadeWeek / plan.limitWeek;
    const expectedProgress = (dayOfWeek - 1) / 5;
    if (weeklyProgress < expectedProgress * 0.9 && todaysMin < plan.todaysMax) {
        const boost = Math.min(Math.ceil(todaysMin * 0.2), plan.todaysMax - todaysMin);
        todaysMin += boost;
    }

    // Friday special: never under-schedule, use higher cap
    if (dayOfWeek === 5 && plan.remainingWeek > 0) {
        const fridayCap = Math.ceil(plan.limitDay * (config.tranch.fridayMaxMultiplier || 1.5));
        todaysMin = Math.min(plan.todaysMax, fridayCap);
    }

    // Upper bound: day-weight-scaled target, capped by todaysMax
    const todaysMaxWeighted = Math.min(plan.todaysMax, Math.max(weightedTarget, todaysMin));

    // Random between todaysMin and todaysMaxWeighted
    let calls;
    if (todaysMin >= todaysMaxWeighted) {
        calls = todaysMaxWeighted;
    } else {
        calls = Math.floor(Math.random() * (todaysMaxWeighted - todaysMin + 1)) + todaysMin;
    }

    // Scale down by remaining day fraction if starting mid-day
    if (dayFraction < 1) {
        const scaledCalls = Math.max(1, Math.round(calls * dayFraction));
        this.logger.info(`${plan.taskType}: scaled ${calls} → ${scaledCalls} calls (dayFraction: ${(dayFraction * 100).toFixed(0)}%)`);
        calls = scaledCalls;
    }

    this.logger.info(`${plan.taskType}: scheduling ${calls} calls (range: ${todaysMin}-${todaysMaxWeighted}, weight: ${dayWeight})`, {
        remainingDay: plan.remainingDay,
        remainingWeek: plan.remainingWeek,
        fairShare: fairShare.toFixed(1),
        weightedTarget,
        dayFraction: (dayFraction * 100).toFixed(0) + '%',
    });

    return calls;
}

/**
 * Compute the working time window: how many tranches fit between now (or startTime) and endTime.
 * Also determines whether a wake_up task is needed.
 */
function _computeTimeWindow() {
    const timezone = process.env.DAILY_PROCESS_TIMEZONE || 'America/New_York';
    const now = new Date();
    const localTimeString = now.toLocaleString('en-US', { timeZone: timezone, hour12: false, hour: '2-digit', minute: '2-digit' });
    const [currentHour, currentMinute] = localTimeString.split(':').map(Number);
    const currentMinutes = currentHour * 60 + currentMinute;

    const [startH, startM] = (config.tranch.startTime || '08:00').split(':').map(Number);
    const [endH, endM] = (config.tranch.endTime || '19:00').split(':').map(Number);
    const startMinutes = startH * 60 + startM;
    const endMinutes = endH * 60 + endM;

    const isBeforeStart = currentMinutes < startMinutes;
    const effectiveNow = Math.max(currentMinutes, startMinutes);
    const remainingMinutes = endMinutes - effectiveNow;

    if (remainingMinutes <= 0) {
        return { maxTranches: 0, isBeforeStart, wakeUpMs: 0 };
    }

    const avgSleepMin = ((config.tranch.sleepLengthMin || 3600000) + (config.tranch.sleepLengthMax || 10800000)) / 2 / 60000;
    const maxLength = config.tranch.maxLength || 150;
    const timePerTranch = maxLength + avgSleepMin;
    // Last tranche doesn't need trailing sleep
    const maxTranches = Math.max(1, Math.floor((remainingMinutes + avgSleepMin) / timePerTranch));

    const wakeUpMs = isBeforeStart ? (startMinutes - currentMinutes) * 60 * 1000 : 0;

    // Fraction of the full working window that remains (for scaling call counts)
    const fullWindowMinutes = endMinutes - startMinutes;
    const dayFraction = Math.min(1, remainingMinutes / fullWindowMinutes);

    this.logger.info(`Time window: ${effectiveNow}min → ${endMinutes}min, ${remainingMinutes}min remaining, max ${maxTranches} tranches, dayFraction: ${(dayFraction * 100).toFixed(0)}%`, {
        isBeforeStart,
        wakeUpMs: wakeUpMs > 0 ? `${(wakeUpMs / 60000).toFixed(0)}min` : 'none',
    });

    return { maxTranches: Math.min(maxTranches, config.tranch.maxCount || 5), isBeforeStart, wakeUpMs, dayFraction };
}

/**
 * Determine how many tranches to use. Based on the total time needed for all tasks
 * vs the per-tranche capacity.
 */
function _computeTrancheCount(typePlans, maxTranches) {
    if (maxTranches <= 0) return 0;

    const maxLengthMs = (config.tranch.maxLength || 150) * 60 * 1000;

    // Estimate total time needed for all tasks using average delays
    let totalTimeMs = 0;
    for (const plan of typePlans) {
        const avgDelay = (plan.delayMin + plan.delayMax) / 2;
        totalTimeMs += avgDelay * plan.callsToday;
    }

    // Minimum tranches needed to fit all tasks
    const minTranches = Math.max(1, Math.ceil(totalTimeMs / maxLengthMs));
    // Max we'd want (don't use more than needed + some randomness)
    const upperBound = Math.min(maxTranches, Math.max(minTranches, minTranches + 2));

    // Random between min and upper bound for natural variation
    let trancheCount;
    if (minTranches >= upperBound) {
        trancheCount = upperBound;
    } else {
        trancheCount = Math.floor(Math.random() * (upperBound - minTranches + 1)) + minTranches;
    }

    this.logger.info(`Tranche count: ${trancheCount} (min: ${minTranches}, max: ${maxTranches}, totalTime: ${(totalTimeMs / 60000).toFixed(0)}min)`);

    return trancheCount;
}

/**
 * Fill tranches with mixed tasks from all types. Uses a proportional distribution
 * algorithm that interleaves tasks randomly within each tranche.
 * 
 * Strategy:
 *   - Distribute each type's calls proportionally across tranches
 *   - Add random variance (±30%) to each tranche to avoid uniform patterns
 *   - Shuffle tasks within each tranche for natural ordering
 *   - Ensure no tranche exceeds maxLength time budget
 */
function _fillTranches(typePlans, trancheCount) {
    if (trancheCount <= 0) return [];

    const maxLengthMs = (config.tranch.maxLength || 150) * 60 * 1000;
    const maxSlots = config.tranch.maxCount || 5;

    // Build tranche slots: trancheCount active tranches positioned randomly in maxSlots slots.
    // The gaps become empty spacer batches (triggering inter-tranche sleeps).
    const slotIndices = [];
    for (let i = 0; i < maxSlots; i++) slotIndices.push(i);

    // Pick which slots will be active, spread across the day
    const activeSlots = _pickActiveSlots(maxSlots, trancheCount);
    
    // Initialize all slots as empty arrays
    const callsArr = [];
    for (let i = 0; i < maxSlots; i++) callsArr.push([]);

    // Track remaining calls per type
    const remaining = typePlans.map(p => p.callsToday);

    // Compute each type's share of total estimated time (for proportional time budgets)
    let totalEstimatedTimeMs = 0;
    const typeTimeEstimates = typePlans.map((plan, ti) => {
        const avgDelay = (plan.delayMin + plan.delayMax) / 2;
        const est = avgDelay * remaining[ti];
        totalEstimatedTimeMs += est;
        return est;
    });

    // Distribute calls across active tranches
    for (let ai = 0; ai < activeSlots.length; ai++) {
        const slotIdx = activeSlots[ai];
        const tranchesLeft = activeSlots.length - ai;
        let trancheTimeMs = 0;

        // Pre-compute proportional time budget per type for this tranche
        // This prevents early types from consuming all the time
        const typeBudgets = typePlans.map((plan, ti) => {
            if (remaining[ti] <= 0 || totalEstimatedTimeMs <= 0) return 0;
            const share = typeTimeEstimates[ti] / totalEstimatedTimeMs;
            return share * maxLengthMs;
        });

        for (let ti = 0; ti < typePlans.length; ti++) {
            if (remaining[ti] <= 0) continue;

            const plan = typePlans[ti];
            const avgDelay = (plan.delayMin + plan.delayMax) / 2;

            // Fair share for this tranche: remaining / tranches_left, with random variance
            const fairShare = remaining[ti] / tranchesLeft;
            const variance = 0.3;
            const min = Math.max(1, Math.floor(fairShare * (1 - variance)));
            const max = Math.min(remaining[ti], Math.ceil(fairShare * (1 + variance)));
            let callsThisTranche = min >= max ? max : Math.floor(Math.random() * (max - min + 1)) + min;

            // Respect this type's proportional time budget
            const typeTimeBudget = typeBudgets[ti];
            const taskTimeMs = callsThisTranche * avgDelay;
            if (taskTimeMs > typeTimeBudget) {
                callsThisTranche = Math.max(0, Math.floor(typeTimeBudget / avgDelay));
            }

            // Also respect overall tranche time budget
            const totalTaskTimeMs = callsThisTranche * avgDelay;
            if (trancheTimeMs + totalTaskTimeMs > maxLengthMs) {
                callsThisTranche = Math.max(0, Math.floor((maxLengthMs - trancheTimeMs) / avgDelay));
            }

            if (callsThisTranche > 0) {
                callsArr[slotIdx].push({ type: plan.taskType, calls: callsThisTranche });
                remaining[ti] -= callsThisTranche;
                const usedMs = callsThisTranche * avgDelay;
                trancheTimeMs += usedMs;
                typeTimeEstimates[ti] -= usedMs;
            }
        }

        // Recalculate total for next tranche's proportions
        totalEstimatedTimeMs = typeTimeEstimates.reduce((s, t) => s + Math.max(0, t), 0);

        // Shuffle tasks within the tranche for natural ordering
        const tranche = callsArr[slotIdx];
        for (let i = tranche.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [tranche[i], tranche[j]] = [tranche[j], tranche[i]];
        }
    }

    // If any calls remain (due to time budget limits), try to fit them into existing tranches
    // or add to the last active tranche
    let hasOverflow = remaining.some(r => r > 0);
    if (hasOverflow) {
        const lastActive = activeSlots[activeSlots.length - 1];
        for (let ti = 0; ti < typePlans.length; ti++) {
            if (remaining[ti] <= 0) continue;
            // Try to append to any active tranche with available time
            for (const slotIdx of activeSlots) {
                if (remaining[ti] <= 0) break;
                const plan = typePlans[ti];
                const avgDelay = (plan.delayMin + plan.delayMax) / 2;
                let trancheTime = 0;
                for (const task of callsArr[slotIdx]) {
                    const taskPlan = typePlans.find(p => p.taskType === task.type);
                    const td = taskPlan ? (taskPlan.delayMin + taskPlan.delayMax) / 2 : avgDelay;
                    trancheTime += td * task.calls;
                }
                const availableMs = maxLengthMs - trancheTime;
                const fitCalls = Math.min(remaining[ti], Math.floor(availableMs / avgDelay));
                if (fitCalls > 0) {
                    // Check if we already have this task type in this tranche
                    const existing = callsArr[slotIdx].find(t => t.type === plan.taskType);
                    if (existing) {
                        existing.calls += fitCalls;
                    } else {
                        callsArr[slotIdx].push({ type: plan.taskType, calls: fitCalls });
                    }
                    remaining[ti] -= fitCalls;
                }
            }
            if (remaining[ti] > 0) {
                this.logger.warn(`Could not fit ${remaining[ti]} ${typePlans[ti].taskType} calls — dropped`, {
                    taskType: typePlans[ti].taskType,
                    droppedCalls: remaining[ti],
                });
            }
        }
    }

    // Remove trailing empty tranches
    while (callsArr.length > 1 && callsArr[callsArr.length - 1].length === 0) {
        callsArr.pop();
    }

    return callsArr;
}

/**
 * Pick which slot indices will be "active" (have tasks).
 * Spreads them evenly across available slots for natural timing gaps.
 */
function _pickActiveSlots(totalSlots, activeCount) {
    if (activeCount >= totalSlots) {
        return Array.from({ length: totalSlots }, (_, i) => i);
    }

    // Evenly space active slots across the total, with slight random jitter
    const slots = [];
    const spacing = totalSlots / activeCount;
    for (let i = 0; i < activeCount; i++) {
        let ideal = Math.round(i * spacing);
        // Small jitter: ±1 slot, but don't overlap or exceed bounds
        const jitter = Math.random() < 0.3 ? (Math.random() < 0.5 ? -1 : 1) : 0;
        ideal = Math.max(0, Math.min(totalSlots - 1, ideal + jitter));
        // Avoid duplicates
        while (slots.includes(ideal)) {
            ideal = (ideal + 1) % totalSlots;
        }
        slots.push(ideal);
    }

    return slots.sort((a, b) => a - b);
}


module.exports = { algorithmSchedulerBeta, _scheduleLightWeekend, _computeDailyQuotas, _computeCallsForDay, _computeTimeWindow, _computeTrancheCount, _fillTranches };
