/**
 * 4-Week Simulation Test
 * Simulates worker behavior over 28 days with configurable scenarios
 */

const { alogorithemScheduler } = require('../../worker_classes/utilities/methods/schedulingMethods/scheduling_methods_alpha/algorithmScheduler');

// Mock configuration
const SIMULATION_CONFIG = {
    startDate: new Date('2025-11-25'),
    weekCount: 4,
    workDaysPerWeek: 5, // Monday-Friday
    
    // API limits for testing
    apis: [
        {
            label: 'LINKEDIN_INVITE_CLASSIC',
            limit_day: 15,
            limit_week: 100,
            delay_min: 45000,
            delay_max: 120000,
            day_constraints: true,
            week_constraints: false
        },
        {
            label: 'LINKEDIN_CREATE_POST',
            limit_day: 1,
            limit_week: 5,
            delay_min: 300000,
            delay_max: 600000,
            day_constraints: false,
            week_constraints: false
        },
        {
            label: 'LINKEDIN_CLASSIC_PEOPLE_SEARCH',
            limit_day: 20,
            limit_week: 100,
            delay_min: 60000,
            delay_max: 120000,
            day_constraints: true,
            week_constraints: false
        }
    ],
    
    // Scenarios to test
    scenarios: {
        normal: true,           // Regular usage within limits
        limitReached: true,     // Test hitting daily/weekly limits
        randomEvents: true,     // Random delays, errors, pauses
        weekTransition: true    // Test week reset behavior
    }
};

// Simulation state
class SimulationState {
    constructor() {
        this.currentDate = new Date(SIMULATION_CONFIG.startDate);
        this.apiUsage = {};
        this.logs = [];
        this.stats = {
            totalCalls: 0,
            dailyLimitsReached: 0,
            weeklyLimitsReached: 0,
            weekResets: 0,
            dayResets: 0
        };
        
        // Initialize API usage tracking
        SIMULATION_CONFIG.apis.forEach(api => {
            this.apiUsage[api.label] = {
                calls_made_day: 0,
                calls_made_week: 0,
                limit_day: api.limit_day,
                limit_week: api.limit_week,
                totalCalls: 0,
                daysActive: 0
            };
        });
    }
    
    log(message, data = {}) {
        const logEntry = {
            date: this.currentDate.toISOString().split('T')[0],
            time: this.currentDate.toTimeString().split(' ')[0],
            message,
            ...data
        };
        this.logs.push(logEntry);
        console.log(`[${logEntry.date} ${logEntry.time}] ${message}`, data);
    }
    
    isWeekday() {
        const day = this.currentDate.getDay();
        return day >= 1 && day <= 5; // Monday-Friday
    }
    
    isStartOfWeek() {
        return this.currentDate.getDay() === 1; // Monday
    }
    
    isStartOfDay() {
        return this.currentDate.getHours() === 0;
    }
    
    advanceDay() {
        this.currentDate.setDate(this.currentDate.getDate() + 1);
        this.currentDate.setHours(0, 0, 0, 0);
    }
    
    resetDailyCounts() {
        this.log('🔄 Daily reset triggered');
        Object.keys(this.apiUsage).forEach(apiLabel => {
            this.apiUsage[apiLabel].calls_made_day = 0;
        });
        this.stats.dayResets++;
    }
    
    resetWeeklyCounts() {
        this.log('🔄 Weekly reset triggered');
        Object.keys(this.apiUsage).forEach(apiLabel => {
            this.apiUsage[apiLabel].calls_made_week = 0;
        });
        this.stats.weekResets++;
    }
    
    makeApiCall(apiLabel, count = 1) {
        if (!this.apiUsage[apiLabel]) return false;
        
        const usage = this.apiUsage[apiLabel];
        
        // Check limits
        if (usage.calls_made_day + count > usage.limit_day) {
            this.log(`⚠️  Daily limit reached for ${apiLabel}`, {
                calls_made: usage.calls_made_day,
                limit: usage.limit_day
            });
            this.stats.dailyLimitsReached++;
            return false;
        }
        
        if (usage.calls_made_week + count > usage.limit_week) {
            this.log(`⚠️  Weekly limit reached for ${apiLabel}`, {
                calls_made: usage.calls_made_week,
                limit: usage.limit_week
            });
            this.stats.weeklyLimitsReached++;
            return false;
        }
        
        // Make the call
        usage.calls_made_day += count;
        usage.calls_made_week += count;
        usage.totalCalls += count;
        this.stats.totalCalls += count;
        
        return true;
    }
    
    simulateDay() {
        this.log(`📅 Simulating ${this.currentDate.toDateString()}`);
        
        // Start of day cleanup
        if (this.isStartOfDay()) {
            this.resetDailyCounts();
        }
        
        // Start of week cleanup
        if (this.isStartOfWeek()) {
            this.resetWeeklyCounts();
        }
        
        // Skip weekends if configured
        if (!this.isWeekday()) {
            this.log('🏖️  Weekend - skipping');
            return;
        }
        
        // Simulate API calls for each API
        SIMULATION_CONFIG.apis.forEach(api => {
            const usage = this.apiUsage[api.label];
            
            // Calculate how many calls to attempt today
            const remainingDaily = usage.limit_day - usage.calls_made_day;
            const remainingWeekly = usage.limit_week - usage.calls_made_week;
            const maxCallsToday = Math.min(remainingDaily, remainingWeekly);
            
            // Simulate attempting 70-90% of limit (realistic usage)
            const targetCalls = Math.floor(maxCallsToday * (0.7 + Math.random() * 0.2));
            
            let callsMade = 0;
            for (let i = 0; i < targetCalls; i++) {
                if (this.makeApiCall(api.label)) {
                    callsMade++;
                } else {
                    break; // Limit reached
                }
            }
            
            if (callsMade > 0) {
                this.log(`✅ ${api.label}: Made ${callsMade} calls`, {
                    daily: `${usage.calls_made_day}/${usage.limit_day}`,
                    weekly: `${usage.calls_made_week}/${usage.limit_week}`
                });
            }
        });
    }
    
    generateReport() {
        console.log('\n' + '='.repeat(80));
        console.log('📊 4-WEEK SIMULATION REPORT');
        console.log('='.repeat(80));
        
        console.log('\n📈 Overall Statistics:');
        console.log(`   Total API Calls: ${this.stats.totalCalls}`);
        console.log(`   Day Resets: ${this.stats.dayResets}`);
        console.log(`   Week Resets: ${this.stats.weekResets}`);
        console.log(`   Daily Limits Hit: ${this.stats.dailyLimitsReached}`);
        console.log(`   Weekly Limits Hit: ${this.stats.weeklyLimitsReached}`);
        
        console.log('\n📊 Per-API Statistics:');
        Object.entries(this.apiUsage).forEach(([label, usage]) => {
            console.log(`\n   ${label}:`);
            console.log(`      Total Calls: ${usage.totalCalls}`);
            console.log(`      Avg Calls/Day: ${(usage.totalCalls / this.stats.dayResets).toFixed(2)}`);
            console.log(`      Limit Utilization: ${((usage.totalCalls / (usage.limit_week * 4)) * 100).toFixed(1)}%`);
        });
        
        console.log('\n' + '='.repeat(80));
    }
}

// Run simulation
async function runSimulation() {
    console.log('🚀 Starting 4-week simulation...\n');
    
    const state = new SimulationState();
    const totalDays = SIMULATION_CONFIG.weekCount * 7;
    
    for (let day = 0; day < totalDays; day++) {
        state.simulateDay();
        state.advanceDay();
    }
    
    state.generateReport();
    
    // Save logs to file
    const fs = require('fs');
    const logFile = `./test/simulation-logs-${Date.now()}.json`;
    fs.writeFileSync(logFile, JSON.stringify(state.logs, null, 2));
    console.log(`\n💾 Detailed logs saved to: ${logFile}`);
}

// Run it
if (require.main === module) {
    runSimulation().catch(console.error);
}

module.exports = { runSimulation, SimulationState, SIMULATION_CONFIG };
