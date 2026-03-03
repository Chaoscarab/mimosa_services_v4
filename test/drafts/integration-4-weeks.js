/**
 * 4-Week Integration Test
 * Tests the ACTUAL worker application with time manipulation
 */

require('module-alias/register');
const path = require('path');
const fs = require('fs');
const { Worker } = require('worker_threads');
const config = require('@config');

// Test configuration
const TEST_CONFIG = {
    // Time manipulation
    startDate: new Date('2025-11-25T00:00:00Z'),
    daysToSimulate: 28,
    timeAcceleration: true, // Use accelerated time instead of real delays
    
    // Test accounts (you'll need actual test data in your DB)
    testAccounts: [
        {
            providerId: 'test-provider-001',
            mediaAccountId: 'test-media-account-001', // Must exist in your test DB
            workspaceId: 'test-workspace-001',
            provider: 'linkedin'
        }
    ],
    
    // Database (use TEST databases, not production!)
    useTestDatabase: true,
    testDbPath: path.resolve(__dirname, '../utilities/database/better-sqlite/database_files/test_worker.db'),
    
    // What to test
    scenarios: {
        dailyResets: true,      // Test START_DAY_CLEANUP
        weeklyResets: true,     // Test START_WEEK_CLEANUP  
        postCreation: true,     // Test LinkedIn post creation
        apiLimits: true,        // Test API limit enforcement
        taskScheduling: true    // Test task queue and scheduling
    }
};

class TimeController {
    constructor(startDate) {
        this.currentDate = new Date(startDate);
        this.realDate = Date;
        this.listeners = [];
    }
    
    // Mock Date for the worker
    getDateOverride() {
        const self = this;
        return class MockDate extends this.realDate {
            constructor(...args) {
                if (args.length === 0) {
                    super(self.currentDate.getTime());
                } else {
                    super(...args);
                }
            }
            
            static now() {
                return self.currentDate.getTime();
            }
        };
    }
    
    advanceTime(hours) {
        const oldDate = new Date(this.currentDate);
        this.currentDate.setHours(this.currentDate.getHours() + hours);
        
        console.log(`⏰ Advanced time: ${oldDate.toISOString()} → ${this.currentDate.toISOString()}`);
        
        // Notify listeners of time change
        this.listeners.forEach(listener => listener(this.currentDate));
    }
    
    onTimeChange(callback) {
        this.listeners.push(callback);
    }
}

class IntegrationTestRunner {
    constructor() {
        this.timeController = new TimeController(TEST_CONFIG.startDate);
        this.workers = new Map();
        this.testResults = {
            daysPassed: 0,
            tasksExecuted: 0,
            apiCallsMade: 0,
            dailyResets: 0,
            weeklyResets: 0,
            postsCreated: 0,
            errors: [],
            timeline: []
        };
    }
    
    async setupTestEnvironment() {
        console.log('🔧 Setting up test environment...\n');
        
        // 1. Ensure test database exists (copy structure from main DB if needed)
        if (TEST_CONFIG.useTestDatabase) {
            if (!fs.existsSync(TEST_CONFIG.testDbPath)) {
                console.log('⚠️  Test database not found. You need to:');
                console.log('   1. Create test database with same schema');
                console.log('   2. Populate with test data (MediaAccount, scheduled_posts, api_limits)');
                console.log(`   3. Path: ${TEST_CONFIG.testDbPath}\n`);
                throw new Error('Test database not found');
            }
        }
        
        // 2. Set config overrides for testing
        process.env.TEST_MODE = 'true';
        process.env.DB_PATH_OVERRIDE = TEST_CONFIG.testDbPath;
        
        console.log('✅ Test environment ready\n');
    }
    
    async createWorker(accountConfig) {
        console.log(`👷 Creating worker for ${accountConfig.providerId}...`);
        
        // Note: This creates a real worker thread running worker.js
        // The worker will use its normal initialization but with test database
        const worker = new Worker(path.resolve(__dirname, '../worker_classes/worker.js'));
        
        const workerState = {
            worker,
            config: accountConfig,
            isReady: false,
            tasks: [],
            messageQueue: []
        };
        
        // Handle worker messages
        worker.on('message', (msg) => {
            this.handleWorkerMessage(workerState, msg);
        });
        
        worker.on('error', (err) => {
            console.error(`❌ Worker error:`, err);
            this.testResults.errors.push({
                time: this.timeController.currentDate.toISOString(),
                error: err.message
            });
        });
        
        // Initialize the worker with test account
        worker.postMessage({
            type: 'start',
            id: accountConfig.providerId,
            mediaAccountId: accountConfig.mediaAccountId,
            date: this.timeController.currentDate // Pass simulated date
        });
        
        this.workers.set(accountConfig.providerId, workerState);
        
        // Wait for worker to be ready
        await this.waitForWorkerReady(workerState);
        
        console.log(`✅ Worker ${accountConfig.providerId} ready\n`);
    }
    
    handleWorkerMessage(workerState, message) {
        const timestamp = this.timeController.currentDate.toISOString();
        
        switch (message.type) {
            case 'workerReady':
                workerState.isReady = true;
                console.log(`✓ Worker initialized at ${timestamp}`);
                break;
                
            case 'stateChange':
                console.log(`📊 State: ${message.state.status} - ${message.state.message}`);
                this.testResults.timeline.push({
                    time: timestamp,
                    type: 'state',
                    data: message.state
                });
                break;
                
            case 'taskComplete':
                this.testResults.tasksExecuted++;
                console.log(`✅ Task complete: ${message.taskType}`);
                
                // Track specific task types
                if (message.taskType === 'create_ln_post') {
                    this.testResults.postsCreated++;
                } else if (message.taskType === 'start_day_cleanup') {
                    this.testResults.dailyResets++;
                } else if (message.taskType === 'start_week_cleanup') {
                    this.testResults.weeklyResets++;
                }
                
                this.testResults.timeline.push({
                    time: timestamp,
                    type: 'task',
                    data: message
                });
                break;
                
            case 'notification':
                console.log(`📢 ${message.notification}`);
                break;
                
            case 'error':
                console.error(`❌ Worker error:`, message.error);
                this.testResults.errors.push({
                    time: timestamp,
                    error: message.error
                });
                break;
        }
    }
    
    waitForWorkerReady(workerState, timeout = 10000) {
        return new Promise((resolve, reject) => {
            const startTime = Date.now();
            const checkInterval = setInterval(() => {
                if (workerState.isReady) {
                    clearInterval(checkInterval);
                    resolve();
                } else if (Date.now() - startTime > timeout) {
                    clearInterval(checkInterval);
                    reject(new Error('Worker initialization timeout'));
                }
            }, 100);
        });
    }
    
    async simulateDay() {
        const dayNumber = this.testResults.daysPassed + 1;
        const dateStr = this.timeController.currentDate.toDateString();
        
        console.log('\n' + '='.repeat(80));
        console.log(`📅 DAY ${dayNumber} - ${dateStr}`);
        console.log('='.repeat(80) + '\n');
        
        // Advance through the day in 4-hour chunks
        for (let hour = 0; hour < 24; hour += 4) {
            console.log(`⏰ Time: ${this.timeController.currentDate.toTimeString().split(' ')[0]}`);
            
            // Worker should process tasks naturally based on its internal logic
            // We just advance time and let it react
            
            // Small delay to let worker process (in test mode, delays are minimal)
            await this.sleep(1000);
            
            // Advance 4 hours
            this.timeController.advanceTime(4);
            
            // If midnight crossed, worker should trigger daily cleanup
            if (this.timeController.currentDate.getHours() === 0) {
                console.log('🌙 Midnight - Daily reset should trigger');
            }
            
            // If Monday, weekly cleanup should trigger  
            if (this.timeController.currentDate.getDay() === 1 && 
                this.timeController.currentDate.getHours() === 0) {
                console.log('📅 Monday - Weekly reset should trigger');
            }
        }
        
        this.testResults.daysPassed++;
    }
    
    async run() {
        try {
            await this.setupTestEnvironment();
            
            console.log('🚀 Starting 4-week integration test...\n');
            console.log(`Start: ${TEST_CONFIG.startDate.toISOString()}`);
            console.log(`Days: ${TEST_CONFIG.daysToSimulate}`);
            console.log(`Accounts: ${TEST_CONFIG.testAccounts.length}\n`);
            
            // Create workers for each test account
            for (const account of TEST_CONFIG.testAccounts) {
                await this.createWorker(account);
            }
            
            // Simulate each day
            for (let day = 0; day < TEST_CONFIG.daysToSimulate; day++) {
                await this.simulateDay();
            }
            
            // Generate report
            this.generateReport();
            
            // Cleanup
            await this.cleanup();
            
        } catch (error) {
            console.error('❌ Test failed:', error);
            throw error;
        }
    }
    
    generateReport() {
        console.log('\n' + '='.repeat(80));
        console.log('📊 4-WEEK INTEGRATION TEST REPORT');
        console.log('='.repeat(80));
        
        console.log('\n📈 Summary:');
        console.log(`   Days Simulated: ${this.testResults.daysPassed}`);
        console.log(`   Tasks Executed: ${this.testResults.tasksExecuted}`);
        console.log(`   Posts Created: ${this.testResults.postsCreated}`);
        console.log(`   Daily Resets: ${this.testResults.dailyResets}`);
        console.log(`   Weekly Resets: ${this.testResults.weeklyResets}`);
        console.log(`   Errors: ${this.testResults.errors.length}`);
        
        if (this.testResults.errors.length > 0) {
            console.log('\n❌ Errors:');
            this.testResults.errors.forEach((err, i) => {
                console.log(`   ${i + 1}. [${err.time}] ${err.error}`);
            });
        }
        
        // Save detailed timeline
        const reportPath = path.resolve(__dirname, `integration-report-${Date.now()}.json`);
        fs.writeFileSync(reportPath, JSON.stringify(this.testResults, null, 2));
        console.log(`\n💾 Detailed report saved: ${reportPath}`);
        
        console.log('\n' + '='.repeat(80) + '\n');
    }
    
    async cleanup() {
        console.log('\n🧹 Cleaning up...');
        for (const [id, workerState] of this.workers) {
            await workerState.worker.terminate();
            console.log(`   Terminated worker: ${id}`);
        }
    }
    
    sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }
}

// Run the test
if (require.main === module) {
    const runner = new IntegrationTestRunner();
    runner.run()
        .then(() => {
            console.log('✅ Test complete');
            process.exit(0);
        })
        .catch((err) => {
            console.error('❌ Test failed:', err);
            process.exit(1);
        });
}

module.exports = { IntegrationTestRunner, TimeController, TEST_CONFIG };
