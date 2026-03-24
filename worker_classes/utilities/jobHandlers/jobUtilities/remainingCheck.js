

const remainingCheck = (data) => {
    const {limit_day, limit_week, limit_month, calls_made_day, calls_made_week, calls_made_month} = data;

    // Treat 0 or undefined as "no limit" (unlimited)
    const remainingDay = (limit_day && limit_day > 0) ? limit_day - (calls_made_day || 0) : Infinity;
    const remainingWeek = (limit_week && limit_week > 0) ? limit_week - (calls_made_week || 0) : Infinity;
    const remainingMonth = (limit_month && limit_month > 0) ? limit_month - (calls_made_month || 0) : Infinity;

    return {
        remainingDay,
        remainingWeek,
        remainingMonth,
        canCall: remainingDay > 0 && remainingWeek > 0 && remainingMonth > 0
    };
}

module.exports = {
    remainingCheck
};