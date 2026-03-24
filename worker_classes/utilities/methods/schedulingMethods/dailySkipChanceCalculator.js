/**
 * dailySkipChanceCalculator (Beta)
 * 
 * Calculates the probability that today should be skipped for activity,
 * based on aggregate weekly progress across ALL task types and the day of week.
 * 
 * Design goals:
 *   - Imitate human activity patterns: higher activity Tue/Wed/Thu, lighter Mon/Fri
 *   - Never skip if behind schedule or if it's Friday with remaining quota
 *   - Aggregate all task types into a single skip decision (no per-API skip logic)
 *   - Saturday has a small chance of light activity; Sunday is always cleanup-only
 */

// Day-of-week activity weights (Mon=1 through Fri=5).
// Higher weight = more activity relative to other days.
// Tue/Wed/Thu are peak days; Mon and Fri are lighter.
const DAY_WEIGHTS = {
    1: 0.85,  // Monday — ramp-up day
    2: 1.15,  // Tuesday — peak
    3: 1.20,  // Wednesday — peak
    4: 1.10,  // Thursday — peak
    5: 0.70,  // Friday — wind-down
};

/**
 * @param {Array<Object>} taskTypes - Array of { apiLabel, limitDay, limitWeek, callsMadeDay, callsMadeWeek }
 * @param {number} dayOfWeek - 0=Sun, 1=Mon, ..., 6=Sat
 * @returns {{ skipChance: number, reason: string, aggregateProgress: number, expectedProgress: number, dayWeight: number }}
 */
function dailySkipChanceCalculator(taskTypes, dayOfWeek) {
    // Sunday — always run cleanup, never skip
    if (dayOfWeek === 0) {
        return { skipChance: 0, reason: 'sunday_cleanup', aggregateProgress: 0, expectedProgress: 0, dayWeight: 0 };
    }

    // Saturday — mostly skip, small chance of light work (handled separately by scheduler)
    if (dayOfWeek === 6) {
        return { skipChance: 0.92, reason: 'saturday', aggregateProgress: 0, expectedProgress: 0, dayWeight: 0 };
    }

    // Filter to task types that have week_constraints (meaningful weekly targets)
    // If a task has no weekly limit or unlimited, it doesn't factor into skip logic
    const constrainedTasks = taskTypes.filter(t => t.limitWeek && t.limitWeek > 0);

    if (constrainedTasks.length === 0) {
        // No weekly-constrained tasks — no reason to skip
        return { skipChance: 0, reason: 'no_weekly_constraints', aggregateProgress: 0, expectedProgress: 0, dayWeight: DAY_WEIGHTS[dayOfWeek] || 1 };
    }

    // Calculate aggregate weekly progress as a weighted average across all constrained task types.
    // Weight by weekly limit so high-volume APIs have proportional influence.
    let totalLimitWeek = 0;
    let totalCallsMadeWeek = 0;
    let totalRemainingWeek = 0;
    let totalLimitDay = 0;

    for (const t of constrainedTasks) {
        totalLimitWeek += t.limitWeek;
        totalCallsMadeWeek += t.callsMadeWeek;
        totalRemainingWeek += Math.max(0, t.limitWeek - t.callsMadeWeek);
        totalLimitDay += t.limitDay;
    }

    const aggregateProgress = totalLimitWeek > 0 ? totalCallsMadeWeek / totalLimitWeek : 0;

    // Expected progress: what fraction of the week's work should be done by end of yesterday.
    // Mon=1→0/5=0%, Tue=2→1/5=20%, Wed=3→2/5=40%, Thu=4→3/5=60%, Fri=5→4/5=80%
    // But weighted by day weights to expect MORE work mid-week.
    const dayWeight = DAY_WEIGHTS[dayOfWeek] || 1;
    
    // Cumulative expected progress through yesterday
    let cumulativeWeight = 0;
    let totalWeekWeight = 0;
    for (let d = 1; d <= 5; d++) {
        totalWeekWeight += DAY_WEIGHTS[d];
        if (d < dayOfWeek) {
            cumulativeWeight += DAY_WEIGHTS[d];
        }
    }
    const expectedProgress = totalWeekWeight > 0 ? cumulativeWeight / totalWeekWeight : 0;

    // Days remaining (including today, Mon-Fri only)
    const daysRemaining = Math.max(1, 6 - dayOfWeek);

    // Friday — never skip, must finish remaining quota
    if (dayOfWeek === 5 && totalRemainingWeek > 0) {
        return { skipChance: 0, reason: 'friday_no_skip', aggregateProgress, expectedProgress, dayWeight };
    }

    // Behind schedule — never skip
    if (aggregateProgress < expectedProgress * 0.9) {
        return { skipChance: 0, reason: 'behind_schedule', aggregateProgress, expectedProgress, dayWeight };
    }

    // Calculate skip probability based on how far ahead of schedule we are
    // Only skip if meaningfully ahead
    if (aggregateProgress <= expectedProgress * 1.1) {
        // On track — no skip
        return { skipChance: 0, reason: 'on_track', aggregateProgress, expectedProgress, dayWeight };
    }

    // Ahead of schedule — calculate how many days we could skip
    // and weight by how "heavy" today should be (skip more on light days)
    const minDaysNeeded = totalLimitDay > 0 ? Math.ceil(totalRemainingWeek / totalLimitDay) : daysRemaining;
    const maxSkippableDays = Math.max(0, daysRemaining - minDaysNeeded);

    if (maxSkippableDays <= 0) {
        return { skipChance: 0, reason: 'no_skippable_days', aggregateProgress, expectedProgress, dayWeight };
    }

    // Base skip probability from calendar slack
    let skipChance = maxSkippableDays / daysRemaining;

    // Modulate by day weight: lighter days (low weight) are more likely to be skipped
    // Invert the weight: low weight → higher skip multiplier
    const skipWeightMultiplier = 1 / dayWeight;
    skipChance = skipChance * skipWeightMultiplier;

    // Cap at 25% — we never want a very high skip chance, activity should be consistent
    skipChance = Math.min(0.25, Math.max(0, skipChance));

    return { skipChance, reason: 'ahead_of_schedule', aggregateProgress, expectedProgress, dayWeight };
}

module.exports = { dailySkipChanceCalculator, DAY_WEIGHTS };
