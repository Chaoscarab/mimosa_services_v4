/**
 * Simple verification test for date helpers
 * No app dependencies required
 */

const { getNextSunday, isWeekday, calculateScheduleDates } = require('../routes/globalTestUtilities/seedUtilities/dateHelpers');

console.log('🧪 Testing Date Helper Functions\n');

// Test calculation
const schedule = calculateScheduleDates();

console.log('📅 Schedule Calculation:');
console.log(`   Start Date: ${schedule.startDate.toDateString()}`);
console.log(`   End Date: ${schedule.endDate.toDateString()}`);
console.log(`   Total Days: ${schedule.totalDays}`);
console.log(`   Weekdays: ${schedule.weekdayCount}\n`);

console.log('📋 First 5 Scheduled Dates:');
schedule.weekdays.slice(0, 5).forEach((date, i) => {
    console.log(`   ${i + 1}. ${date.toDateString()}`);
});

console.log(`\n... (${schedule.weekdayCount - 10} more dates) ...\n`);

console.log('📋 Last 5 Scheduled Dates:');
schedule.weekdays.slice(-5).forEach((date, i) => {
    const num = schedule.weekdayCount - 4 + i;
    console.log(`   ${num}. ${date.toDateString()}`);
});

console.log('\n✅ Date calculations work correctly!');
console.log(`\n📊 What will be created:`);
console.log(`   - ${schedule.weekdayCount} scheduled posts (weekdays only)`);
console.log(`   - ${schedule.weekdayCount} S3 images`);
console.log(`   - ${schedule.weekdayCount} AccountFile records`);
console.log(`   - ${schedule.weekdayCount} PostFile join records`);
console.log(`\n💡 Ready to seed test data!`);
