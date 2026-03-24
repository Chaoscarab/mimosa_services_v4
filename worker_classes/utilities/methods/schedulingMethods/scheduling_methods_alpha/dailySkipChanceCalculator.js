const dailySkipChanceCalculator = (limit_day, limit_week, calls_made_day, calls_made_week, dayOfWeek) => {
  // Calculate remaining calls needed
  const remainingCalls = limit_week - calls_made_week;
  
  // Calculate remaining week days in week (including today)

  const remainingDays = 5 - dayOfWeek;
  // Edge cases
  if (remainingDays <= 0) {
    return 1; // Week is over, skip
  }
  
  if (remainingCalls <= 0) {
    return 1; // Already met weekly goal, skip
  }

  if (limit_day - calls_made_day <= 0) {
    return 1; // Already met daily goal, skip
  }
  
  if (remainingCalls > remainingDays * limit_day) {
    return 0; // Impossible to meet goal even using max every day, don't skip
  }
  
  // Calculate average calls per remaining day needed to hit exactly weeklyMax
  const avgCallsPerDay = remainingCalls / remainingDays;
  
  // If average is greater than daily limit, we must use daily limit every day
  if (avgCallsPerDay >= limit_day) {
    return 0; // Cannot skip, need maximum calls
  }
  
  // Calculate minimum days needed if we use daily limit
  const minDaysNeeded = Math.ceil(remainingCalls / limit_day);

  // Calculate maximum days we can skip
  const maxSkippableDays = remainingDays - minDaysNeeded;
  
  // Probability of skipping is ratio of skippable days to total remaining days
  // This assumes uniform distribution of skipped days across the week
  const skipProbability = maxSkippableDays / remainingDays;
  return Math.max(0, Math.min(1, skipProbability));
}

module.exports = {dailySkipChanceCalculator}