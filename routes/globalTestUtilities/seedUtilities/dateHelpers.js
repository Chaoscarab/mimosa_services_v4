/**
 * Date Helper Functions for Test Data Seeding
 * No dependencies - can be used standalone
 */

/**
 * Calculate the next Sunday from a given date
 */
function getNextSunday(date = new Date()) {
    const result = new Date(date);
    const dayOfWeek = result.getDay();
    const daysUntilSunday = dayOfWeek === 0 ? 7 : 7 - dayOfWeek;
    result.setDate(result.getDate() + daysUntilSunday);
    result.setHours(0, 0, 0, 0);
    return result;
}

/**
 * Check if a date is a weekday (Monday-Friday)
 */
function isWeekday(date) {
    const day = date.getDay();
    return day >= 1 && day <= 5;
}

/**
 * Calculate all weekday dates from today for 30 days + days to next Sunday
 */
function calculateScheduleDates(startDate = new Date()) {
    const today = new Date(startDate);
    today.setHours(0, 0, 0, 0);
    
    const nextSunday = getNextSunday(today);
    const totalDays = 30 + Math.ceil((nextSunday - today) / (1000 * 60 * 60 * 24));
    
    const weekdays = [];
    
    for (let i = 0; i < totalDays; i++) {
        const date = new Date(today);
        date.setDate(date.getDate() + i);
        
        if (isWeekday(date)) {
            weekdays.push(date);
        }
    }
    
    return {
        startDate: today,
        endDate: new Date(today.getTime() + (totalDays - 1) * 24 * 60 * 60 * 1000),
        totalDays,
        weekdayCount: weekdays.length,
        weekdays
    };
}

module.exports = {
    getNextSunday,
    isWeekday,
    calculateScheduleDates
};
