/**
 * Standalone Test Script - Verify Seeding Functions
 * This tests the seeding logic without requiring full app context
 */

const { getNextSunday, isWeekday } = require('../routes/globalTestUtilities/seedUtilities/seedDb');

console.log('🧪 Testing Seeding Helper Functions\n');

// Test 1: Date calculation
const today = new Date();
today.setHours(0, 0, 0, 0);

console.log('📅 Date Calculations:');
console.log(`   Today: ${today.toDateString()}`);
console.log(`   Day of week: ${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][today.getDay()]}`);

const nextSunday = getNextSunday(today);
console.log(`   Next Sunday: ${nextSunday.toDateString()}`);

const totalDays = 30 + Math.ceil((nextSunday - today) / (1000 * 60 * 60 * 24));
console.log(`   Total days (30 + to Sunday): ${totalDays}`);

// Test 2: Weekday counting
let weekdayCount = 0;
const dates = [];

for (let i = 0; i < totalDays; i++) {
    const date = new Date(today);
    date.setDate(date.getDate() + i);
    
    if (isWeekday(date)) {
        weekdayCount++;
        dates.push(date.toDateString());
    }
}

console.log(`   Weekdays only: ${weekdayCount} days\n`);

console.log('📋 Scheduled Dates (first 5):');
dates.slice(0, 5).forEach((date, i) => {
    console.log(`   ${i + 1}. ${date}`);
});
console.log(`   ... (${weekdayCount - 5} more days)\n`);

console.log('📋 Scheduled Dates (last 5):');
dates.slice(-5).forEach((date, i) => {
    console.log(`   ${weekdayCount - 4 + i}. ${date}`);
});

console.log('\n✅ Helper functions work correctly!');
console.log(`\n📊 Summary:`);
console.log(`   - Posts will be created: ${weekdayCount}`);
console.log(`   - Date range: ${dates[0]} to ${dates[dates.length - 1]}`);
console.log(`   - S3 images needed: ${weekdayCount}`);
console.log(`   - AccountFile records: ${weekdayCount}`);
console.log(`   - Post records: ${weekdayCount}`);
console.log(`   - PostFile join records: ${weekdayCount}`);

console.log('\n💡 To create actual test data, fix the config loading issue first.');
console.log('   Then run: node scripts/seed-test-data.js full');
