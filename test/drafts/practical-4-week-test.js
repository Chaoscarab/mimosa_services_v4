/**
 * Practical 4-Week Test
 * Runs one day at a time with manual progression
 * 
 * Usage:
 *   node test/practical-4-week-test.js run-day 1
 *   node test/practical-4-week-test.js run-day 2
 *   ... repeat for 28 days
 *   node test/practical-4-week-test.js report
 */

require('module-alias/register');
const fs = require('fs');
const path = require('path');
const { rawQuery } = require('../../utilities/database/postgres/pool');

const STATE_FILE = path.resolve(__dirname, 'test-state.json');

// Initialize or load test state
function loadState() {
    if (fs.existsSync(STATE_FILE)) {
        return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    }
    return {
        startDate: new Date().toISOString().split('T')[0],
        currentDay: 0,
        logs: [],
        stats: {
            totalTasks: 0,
            postsCreated: 0,
            invitesSent: 0,
            dailyResets: 0,
            weeklyResets: 0,
            apiLimitHits: 0
        }
    };
}

function saveState(state) {
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

async function runDay(dayNumber) {
    const state = loadState();
    
    if (dayNumber !== state.currentDay + 1) {
        console.error(`❌ Expected day ${state.currentDay + 1}, got ${dayNumber}`);
        console.error(`   Run days in sequence starting from day 1`);
        process.exit(1);
    }
    
    console.log('\n' + '='.repeat(80));
    console.log(`📅 DAY ${dayNumber} OF 28-DAY TEST`);
    console.log('='.repeat(80) + '\n');
    
    const testDate = new Date(state.startDate);
    testDate.setDate(testDate.getDate() + dayNumber - 1);
    console.log(`Test Date: ${testDate.toDateString()}\n`);
    
    // Check if it's Monday (weekly reset)
    if (testDate.getDay() === 1) {
        console.log('📅 MONDAY - Weekly reset expected\n');
    }
    
    try {
        // 1. Check current API usage
        console.log('📊 Current API Usage:');
        const apiUsage = await rawQuery(`
            SELECT 
                "apiLabel",
                "calls_made_day",
                "limit_day",
                "calls_made_week",
                "limit_week"
            FROM "api_limits"
            ORDER BY "apiLabel"
        `);
        
        apiUsage.rows.forEach(row => {
            console.log(`   ${row.apiLabel}:`);
            console.log(`      Daily: ${row.calls_made_day}/${row.limit_day}`);
            console.log(`      Weekly: ${row.calls_made_week}/${row.limit_week}`);
        });
        console.log();
        
        // 2. Check scheduled posts for today
        console.log('📝 Scheduled Posts for Today:');
        const posts = await rawQuery(`
            SELECT COUNT(*) as count
            FROM "scheduled_posts"
            WHERE DATE("postDate") <= $1
            AND "posted" IS NULL
        `, [testDate.toISOString().split('T')[0]]);
        console.log(`   ${posts.rows[0].count} posts pending\n`);
        
        // 3. Instructions for manual testing
        console.log('🎯 Testing Steps:');
        console.log('   1. Start your application normally');
        console.log('   2. Let workers run for their natural cycle');
        console.log('   3. Monitor logs for task execution');
        console.log('   4. When done, press Ctrl+C to stop\n');
        
        console.log('⏳ Waiting for your testing...');
        console.log('   (Press Enter when you\'ve completed today\'s testing)\n');
        
        // Wait for user input
        await new Promise(resolve => {
            process.stdin.once('data', resolve);
        });
        
        // 4. Capture end-of-day stats
        console.log('\n📊 End of Day Stats:');
        
        const endApiUsage = await rawQuery(`
            SELECT 
                "apiLabel",
                "calls_made_day",
                "calls_made_week"
            FROM "api_limits"
            ORDER BY "apiLabel"
        `);
        
        let dayCallsTotal = 0;
        endApiUsage.rows.forEach(row => {
            console.log(`   ${row.apiLabel}: ${row.calls_made_day} calls today`);
            dayCallsTotal += parseInt(row.calls_made_day);
        });
        console.log(`   Total: ${dayCallsTotal} API calls today\n`);
        
        const postsCreated = await rawQuery(`
            SELECT COUNT(*) as count
            FROM "scheduled_posts"
            WHERE DATE("posted") = $1
        `, [testDate.toISOString().split('T')[0]]);
        console.log(`   Posts created today: ${postsCreated.rows[0].count}\n`);
        
        // Update state
        state.currentDay = dayNumber;
        state.logs.push({
            day: dayNumber,
            date: testDate.toISOString().split('T')[0],
            apiCalls: dayCallsTotal,
            postsCreated: parseInt(postsCreated.rows[0].count)
        });
        state.stats.totalTasks += dayCallsTotal;
        state.stats.postsCreated += parseInt(postsCreated.rows[0].count);
        
        saveState(state);
        
        console.log('✅ Day completed and logged\n');
        
        if (dayNumber < 28) {
            console.log(`Next: node test/practical-4-week-test.js run-day ${dayNumber + 1}\n`);
        } else {
            console.log('🎉 28-day test complete! Run report to see results.\n');
        }
        
    } catch (error) {
        console.error('❌ Error:', error);
        process.exit(1);
    }
    
    process.exit(0);
}

function generateReport() {
    const state = loadState();
    
    if (state.currentDay === 0) {
        console.log('❌ No test data found. Run day 1 first.\n');
        process.exit(1);
    }
    
    console.log('\n' + '='.repeat(80));
    console.log('📊 4-WEEK TEST REPORT');
    console.log('='.repeat(80));
    
    console.log(`\nTest Period: ${state.startDate} to ${state.logs[state.logs.length - 1]?.date || 'ongoing'}`);
    console.log(`Days Completed: ${state.currentDay} / 28\n`);
    
    console.log('📈 Overall Stats:');
    console.log(`   Total API Calls: ${state.stats.totalTasks}`);
    console.log(`   Posts Created: ${state.stats.postsCreated}`);
    console.log(`   Avg Calls/Day: ${(state.stats.totalTasks / state.currentDay).toFixed(1)}`);
    console.log(`   Avg Posts/Day: ${(state.stats.postsCreated / state.currentDay).toFixed(1)}\n`);
    
    console.log('📅 Daily Breakdown:');
    state.logs.forEach(log => {
        const date = new Date(log.date);
        const dayName = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][date.getDay()];
        console.log(`   Day ${log.day} (${dayName} ${log.date}): ${log.apiCalls} calls, ${log.postsCreated} posts`);
    });
    
    // Weekly aggregation
    console.log('\n📊 Weekly Breakdown:');
    for (let week = 0; week < 4; week++) {
        const weekLogs = state.logs.filter(l => 
            l.day >= (week * 7) + 1 && l.day <= (week + 1) * 7
        );
        const weekCalls = weekLogs.reduce((sum, l) => sum + l.apiCalls, 0);
        const weekPosts = weekLogs.reduce((sum, l) => sum + l.postsCreated, 0);
        console.log(`   Week ${week + 1}: ${weekCalls} calls, ${weekPosts} posts`);
    }
    
    console.log('\n' + '='.repeat(80) + '\n');
}

function reset() {
    if (fs.existsSync(STATE_FILE)) {
        fs.unlinkSync(STATE_FILE);
        console.log('✅ Test state reset. Start fresh with day 1.\n');
    } else {
        console.log('ℹ️  No test state to reset.\n');
    }
}

// CLI
const command = process.argv[2];
const arg = process.argv[3];

switch (command) {
    case 'run-day':
        if (!arg || isNaN(arg)) {
            console.error('Usage: node practical-4-week-test.js run-day <day-number>');
            process.exit(1);
        }
        runDay(parseInt(arg));
        break;
        
    case 'report':
        generateReport();
        break;
        
    case 'reset':
        reset();
        break;
        
    default:
        console.log('Usage:');
        console.log('  node practical-4-week-test.js run-day <1-28>  - Run a specific day');
        console.log('  node practical-4-week-test.js report          - Generate report');
        console.log('  node practical-4-week-test.js reset           - Start over');
        console.log();
        break;
}
