

const remainingCheck = (data) => {
    const {limit_day, limit_week, calls_made_day, calls_made_week} = data;

    // Check remaining limits
    const remainingDay = limit_day - calls_made_day;
    const remainingWeek = limit_week - calls_made_week;

    return {
        remainingDay,
        remainingWeek,
        canCall: remainingDay > 0 && remainingWeek > 0
    };
}

module.exports = {
    remainingCheck
};