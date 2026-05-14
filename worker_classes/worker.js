require('module-alias/register');
const EventEmitter = require('events');
const path = require('path');
const config = require('@config');
const { parentPort } = require('worker_threads');
const { AppLogger } = require('../utilities/winston/winston');
const { createWALConnection } = require('../utilities/database/better-sqlite/createWALConnection');
const { TimeoutClass } = require('./utilities/methods/coreMethods/timeoutClass');

// Import modular components
const { initializeWorkerMethods } = require('./WorkerInitializer');
const { setupMessageHandlers } = require('./WorkerMessageHandlers');
const { executeTask } = require('./taskExecutors');

class ClientWorker extends EventEmitter {
    constructor() {
        super();
        this.running = false
        this.id = null
        this.logger = null
        this.sqlite = null
        this.apiCleanup = null; 
        this.apiSync = null;
        this.notificationSync = null;
        this.notificationPull = null;
        this.notificationCleanup = null;
        this.isShuttingDown = false;
        this.isInitialized = false;
        this.mediaAccountId = null;
        this.isDailyRestart = false;
        
        // Scheduling and task management
        this.scheduledTasks = []
        this.impromptuTasks = []
        this.timeBoundTasks = []
        this.nextTimeBoundTask = null;
        this.currentTask = null;
        this.timeOfLastTask = null
        this.trancheStartTime = null;
        this.processingQueue = false;
        this.activeOperations = new Set();
        this.timeoutHandler = null;
        
        // Test-related properties
        this.testId = null;
        this.inviteTest = null;
        this.previewConnectionRequestWithLLM = null;
        this.date = null;
        this.OriginalDate = Date;
        
        // Methods will be initialized in start()
        this.getApiMethod = null;
        this.algorithmSchedulerBeta = null;
    }


    async start(id, mediaAccountID, testObj = null, options = {}){
        try{
            this.id = id;
            this.mediaAccountId = mediaAccountID;
            this.isDailyRestart = options.isDailyRestart === true;

            // Initialize logger first before any logging operations
            try {
                // Test workers use testLogs directory with simple non-rotating filenames
                if (testObj) {
                    this.logger = new AppLogger({
                        ...config.winston,
                        logDir: './testLogs',
                        useSimpleFilename: true,  // Use simple filenames instead of date-based rotation
                        maxFiles: false  // Disable log rotation for test workers
                    });
                } else {
                    this.logger = new AppLogger({...config.winston, logDir: `${config.winston.logDir}/worker-${this.id}`});
                }
            } catch (loggerError) {
                // Fallback to test workers directory if worker-specific directory fails
                const fallbackDir = testObj ? './testLogs' : './logs';
                this.logger = new AppLogger({
                    ...config.winston, 
                    logDir: fallbackDir, 
                    useSimpleFilename: testObj ? true : false,
                    maxFiles: testObj ? false : undefined
                });
                this.logger.error('Failed to create worker-specific logger, using fallback', { 
                    error: loggerError.message,
                    fallbackDir,
                    isTestWorker: !!testObj
                });
            }
            
            this.timeoutHandler = new TimeoutClass(this.logger, (msg) => this.sendNotification(msg));

            // Now handle test object after logger is initialized
            if(testObj){
                this.date = testObj.simDateVar;
                this.testId = testObj.id;
                this.dayCounter = testObj.dayCounter || 0;
                this.logger.info(`Starting worker with test date: ${this.date}`, {
                    testId: this.testId,
                    dayCounter: this.dayCounter,
                    day: this.dayCounter + 1
                });
                this.setupDateOverride(this.date)
            }

            this.logger.info(`Worker ${id} created with mediaAccountId: ${mediaAccountID}`, {
                id,
                mediaAccountId: mediaAccountID,
                mediaAccountIdType: typeof mediaAccountID,
                isDailyRestart: this.isDailyRestart
            });

            this.logger.info('Worker startup context', {
                workerId: this.id,
                mediaAccountId: this.mediaAccountId,
                isDailyRestart: this.isDailyRestart,
                isTestWorker: !!this.testId,
                testId: this.testId || null,
                dayCounter: this.dayCounter ?? null
            });

            // Use a persistent database path - shared across all workers
            // All workers use the same database file but filter by account_id
            const dbPath = path.resolve(process.cwd(), 'utilities/database/better-sqlite/database_files/worker_shared.db');
            this.sqlite = createWALConnection(dbPath, undefined, this.logger);

            this.logger.info(`Worker ${this.id} started`);

            // Initialize all worker methods using the modular initializer
            initializeWorkerMethods(this);

            // Debug: Verify method binding
            this.logger.debug('getApiMethod bound:', typeof this.getApiMethod);
            this.logger.debug('getApiMethod function:', this.getApiMethod.toString().substring(0, 100));
            
            this.running = true;

            this.logger.info(`Worker ${this.id} basic initialization complete`);

        }catch(e){
            this.running = false;
            this.logger.error(`Worker ${this.id} start error`, e);
            parentPort.postMessage({
                type: "error",
                error: e,
            });
        }
        if(this.running){
            // Check for existing pause incidents - stay paused if found
            try {
                const pauseIncidents = await this.getIncidentsByType('paused');
                
                if (pauseIncidents && pauseIncidents.length > 0) {
                    this.logger.warn('Pause incident found on startup - worker will remain paused', {
                        incidentCount: pauseIncidents.length,
                        latestIncident: pauseIncidents[pauseIncidents.length - 1]
                    });
                    
                    // Set paused state directly (don't call this.pause() — it creates a new incident)
                    this.running = false;
                    if(parentPort) {
                        parentPort.postMessage({type: 'stateChange', state: {status: 'paused'}});
                    }
                    
                    return;
                }
            } catch (error) {
                this.logger.warn('Error checking for pause incidents on startup', {
                    error: error.message
                });
                // Continue with startup even if incident check fails
            }
            
            // Start the event-driven system 
            await this.initializeEventDrivenSystem();
            this.isInitialized = true;
        }
        return
    }

    pause(message = ''){
        this.running = false;
        this.clearTimeBoundWatch();
        // Only interrupt if there's an active processor (i.e., a task is running)
        if(this.timeoutHandler && this.timeoutHandler.resolveProcessor) {
            this.timeoutHandler.interrupt();
        }
        if(this.currentTask) {
            this.scheduledTasks.unshift([this.currentTask]);
        }
        this.logger.info(`Worker ${this.id} paused`, { message: message || 'No message provided' });
        
        // Only send message to parent if parentPort is available
        if(parentPort) {
            parentPort.postMessage({type: 'stateChange', state: {status: 'paused'}})
        }
        
        // Create pause incident asynchronously (don't block the pause)
        if (this.createIncident && this.mediaAccountId) {
            this.createIncident('paused', message)
                .catch(error => {
                    this.logger.error('Failed to create pause incident', {
                        error: error.message,
                        message: message
                    });
                });
        }
    }

    async stop(message = '', reason = ''){
        this.running = false;
        this.clearTimeBoundWatch();
        // Only interrupt if there's an active processor (i.e., a task is running)
        if(this.timeoutHandler && this.timeoutHandler.resolveProcessor) {
            this.timeoutHandler.interrupt();
        }
        if(this.currentTask) {
            this.scheduledTasks.unshift([this.currentTask]);
        }
        
        this.logger.info(`Worker ${this.id} stopped`, { message: message || 'No message provided' });

        // Notify UI immediately that the worker is shutting down
        if(parentPort) {
            parentPort.postMessage({type: 'stateChange', state: {status: 'shutting_down', message: message || 'Worker stopping'}});
        }
        
        // Create stop incident asynchronously (don't block the stop)
        if (this.createIncident && this.mediaAccountId) {
           await this.createIncident('stopped', message)
                .catch(error => {
                    this.logger.error('Failed to create stop incident', {
                        error: error.message,
                        message: message
                    });
                });
        }
        this.shutdown()


    }

    async resume(){
        let incident = await this.getIncidentsByType('paused')
        if(incident && incident.length > 0){
            await this.deleteIncidentsByType('paused')
        }
        if(!this.running && !this.isShuttingDown){
            this.running = true;
            this.logger.info(`Worker ${this.id} resumed`);

            // Notify frontend that worker is no longer paused
            if(parentPort) {
                parentPort.postMessage({type: 'stateChange', state: {status: 'running', message: 'Worker resumed'}});
            }
            
            // If event-driven system wasn't initialized yet (paused on startup), initialize it now
            if(!this.isInitialized){
                this.logger.info(`Worker ${this.id} initializing event-driven system after resume`);
                await this.initializeEventDrivenSystem();
                this.isInitialized = true;
            } else {

                this.triggerTaskProcessing();
                
                // Notify WorkerManager that worker is ready to accept tasks again
                if(parentPort) {
                    parentPort.postMessage({
                        type: "workerReady",
                        workerId: this.id,
                        testId: this.testId ? this.testId : null,
                    });
                }
            }
        }
    }    

async initializeEventDrivenSystem() {
        try {
            // Pull notifications from PostgreSQL to SQLite on startup
            this.logger.info('Pulling notifications from PostgreSQL to SQLite on startup');
            try {
                await this.notificationPull();
            } catch (pullError) {
                this.logger.error('Failed to pull notifications during startup', {
                    error: pullError.message,
                    stack: pullError.stack
                });
                // Continue with startup even if pull fails
            }
            
            // For test workers on Day 2+, sync yesterday's data to Postgres, then reset for new day
            if(this.testId && this.dayCounter > 0){
                // Get today's day of week (0=Sunday, 1=Monday, etc.)
                const todayDayOfWeek = this.date.getDay();
                
                // If today is Monday, skip apiCleanup because Sunday already reset weekly counter
                if(todayDayOfWeek === 1){
                    this.logger.info(`Test worker Day ${this.dayCounter + 1} (Monday): Skipping apiCleanup - yesterday was Sunday (weekly reset)`);
                } else {
                    // Normal day (not Monday), sync yesterday's data to Postgres
                    this.logger.info(`Test worker Day ${this.dayCounter + 1}: Syncing previous day's data to Postgres`);
                    await this.apiCleanup();
                }
                
                this.logger.info(`Test worker Day ${this.dayCounter + 1}: Running data reset for new day`);
                // Then reset daily counter in Postgres (weekly counter preserved)
                const {startDayCleanup} = require('./utilities/jobHandlers/startDayCleanup');
                await startDayCleanup.call(this);
            }

            // For normal workers, perform explicit daily reset only on scheduled daily restart
            if (!this.testId && this.isDailyRestart) {
                this.logger.info('Scheduled daily restart detected - running startDayCleanup before initial sync');
                const {startDayCleanup} = require('./utilities/jobHandlers/startDayCleanup');
                await startDayCleanup.call(this);
            }
            
            // Sync api limits and usage (after cleanup for test workers)
            await this.performInitialSync();

            // Only treat startup sync as daily-reset eligible once
            this.isDailyRestart = false;

            // Get initial scheduled tasks - don't fail if this errors
            try {
                const tasks = await this.getScheduledTasks();
                this.scheduledTasks = Array.isArray(tasks) ? tasks : [];
                this.logger.info(`Worker ${this.id} loaded ${this.scheduledTasks.length} scheduled task batches`);
                if (this.scheduledTasks.length > 0) {
                    this.logger.info(`Task batches: ${JSON.stringify(this.scheduledTasks.map((batch, i) => `Batch ${i}: ${batch.length} tasks`))}`);
                }
            } catch (schedError) {
                this.logger.warn(`Worker ${this.id} could not load scheduled tasks, continuing anyway`, {
                    error: schedError.message
                });
                this.scheduledTasks = []; // Initialize as empty array
            }

            this.logger.info(`Worker ${this.id} event-driven system initialized`);
            
            // Notify WorkerManager that worker is ready to accept tasks
            parentPort.postMessage({type: 'stateChange', state: {status: 'running', message: 'Worker initialized and running'}});
            parentPort.postMessage({
                type: "workerReady",
                workerId: this.id,
                testId: this.testId ? this.testId : null,
            });
            this.logger.info(`Worker ${this.id} initialization complete and ready`);

            // Process any initial tasks
            this.triggerTaskProcessing();

            // Keep the worker alive by waiting for events
            while (this.running && !this.isShuttingDown) {
                await new Promise(resolve => setTimeout(resolve, 1000));
            }

        } catch(e) {
            this.running = false;
            this.logger.error(`Worker ${this.id} initializeEventDrivenSystem error`, {
                error: e.message,
                stack: e.stack
            });
            parentPort.postMessage({
                type: "error",
                error: e,
            });
        }
    }


    handleNewTask(task) {
        this.logger.info('New task received', { taskId: task.id, type: task.type });
        this.impromptuTasks.push(task);

        // Notify UI that worker is actively processing
        if(parentPort) {
            parentPort.postMessage({type: 'stateChange', state: {status: 'running', message: `Processing task: ${task.type}`}});
        }
        this.triggerTaskProcessing();
    }

    handleTaskCompleted(result) {
        this.logger.info('Task completed', { 
            taskId: result.id, 
            success: result.success, 
            duration: result.duration 
        });
        
        parentPort.postMessage({
            type: "taskCompleted",
            data: result
        });

        // Notify UI - report idle if no more tasks pending, otherwise still running
        const hasPendingTasks = (this.scheduledTasks.length > 0 && this.scheduledTasks[0]?.length > 0)
            || this.impromptuTasks.length > 0
            || this.timeBoundTasks.length > 0;
        if(parentPort) {
            parentPort.postMessage({type: 'stateChange', state: {
                status: hasPendingTasks ? 'running' : 'idle',
                message: hasPendingTasks ? 'Processing tasks' : 'Task completed - waiting for next task'
            }});
        }
    }


   triggerTaskProcessing() {
        if (!this.running || this.isShuttingDown || this.processingQueue) {
            return;
        }
        // Use setImmediate to avoid blocking the event loop
        setImmediate(() => {
            this.processAvailableTasks();
        });
    }

    removeTask(trancheIndex, taskType) {
        // If the current task matches, clear it and interrupt
        if (this.currentTask && this.currentTask.type === taskType) {
            this.logger.info(`Removing current task`, { taskType, trancheIndex });
            this.currentTask = null;
            if (this.timeoutHandler && this.timeoutHandler.resolveProcessor && !this.timeoutHandler.isResolved) {
                this.timeoutHandler.interrupt();
            }
            this.sendNotification(`Removed active task: ${taskType}`);
            return;
        }

        // Otherwise remove from the specified tranche
        if (!Array.isArray(this.scheduledTasks) || trancheIndex >= this.scheduledTasks.length) {
            this.logger.warn(`Cannot remove task: tranche index ${trancheIndex} out of range`, {
                taskType,
                trancheIndex,
                totalTranches: this.scheduledTasks?.length || 0
            });
            return;
        }

        const tranche = this.scheduledTasks[trancheIndex];
        if (!Array.isArray(tranche)) {
            this.logger.warn(`Cannot remove task: tranche ${trancheIndex} is not an array`);
            return;
        }

        const taskIndex = tranche.findIndex(t => t.type === taskType);
        if (taskIndex === -1) {
            this.logger.warn(`Task ${taskType} not found in tranche ${trancheIndex}`);
            return;
        }

        const removed = tranche.splice(taskIndex, 1)[0];
        this.logger.info(`Removed task from tranche`, {
            taskType: removed.type,
            calls: removed.calls || 1,
            trancheIndex,
            remainingInTranche: tranche.length
        });
        this.sendNotification(`Removed ${taskType} from tranche #${trancheIndex + 1}`);
    }

    sendNotification(message){
        // Persist to SQLite (fire-and-forget)
        if (this.sqlite?.helpers) {
            this.sqlite.helpers.insertNotification(this.id, 'Log', message).catch(err => {
                if (this.logger) {
                    this.logger.error('Failed to save notification to SQLite', { error: err.message });
                }
            });
        }

        parentPort.postMessage({
            type: "notification",
            notification: message,
            timestamp: new Date().toISOString()
        });
    }

    startTimeBoundWatch() {
        if (this.timeBoundTasks.length === 0 || this.nextTimeBoundTask !== null) return;

        const nextTask = this.timeBoundTasks[0];
        const now = Date.now();
        const scheduledTime = new Date(nextTask.scheduledTime).getTime();
        const waitTime = Math.max(0, scheduledTime - now);

        this.logger.info(`Starting time-bound watch, next task in ${waitTime}ms`, {
            taskType: nextTask.type,
            scheduledTime: new Date(nextTask.scheduledTime).toISOString(),
            waitTime
        });

        this.nextTimeBoundTask = setTimeout(() => {
            const task = this.timeBoundTasks.shift();
            this.nextTimeBoundTask = null;

            this.logger.info('Time-bound task ready, interrupting for execution', {
                taskType: task.type,
                scheduledTime: new Date(task.scheduledTime).toISOString()
            });

            // Add to front of impromptu queue for immediate execution
            this.impromptuTasks.unshift(task);

            // Interrupt current wait/sleep to pick up the task sooner
            if (this.timeoutHandler && this.timeoutHandler.resolveProcessor && !this.timeoutHandler.isResolved) {
                this.timeoutHandler.interrupt();
            }

            this.triggerTaskProcessing();
        }, waitTime);
    }

    clearTimeBoundWatch() {
        if (this.nextTimeBoundTask !== null) {
            clearTimeout(this.nextTimeBoundTask);
            this.nextTimeBoundTask = null;
        }
    }


async processAvailableTasks() {
        if (!this.running || this.isShuttingDown || this.processingQueue) {
            return;
        }

        this.processingQueue = true;

        try {

            // Start time-bound watch if there are pending time-bound tasks
            this.startTimeBoundWatch();

            // Process impromptu tasks with highest priority — before any spacer/sleep logic
            // This ensures time-bound tasks (e.g., scheduled posts) are not delayed by spacer sleeps
            if (this.impromptuTasks.length > 0) {
                const task = this.impromptuTasks.shift();
                this.logger.info('Processing impromptu task before spacer/sleep', { taskType: task.type });
                await executeTask(task, this);
                return; // finally block will re-trigger processing for remaining tasks
            }

            // If the current batch is empty, it's an activity spacer — sleep and remove it
            if(Array.isArray(this.scheduledTasks) && this.scheduledTasks.length > 0 &&
               (!Array.isArray(this.scheduledTasks[0]) || this.scheduledTasks[0].length === 0)){
                this.scheduledTasks.shift();
                if(this.scheduledTasks.length > 0){
                    this.logger.info(`Empty spacer batch — sleeping between tranches (${this.scheduledTasks.length} batches remaining)`);
                    await this.sleep('long_sleep');
                    // If sleep was interrupted for an impromptu task, re-enter to process it first
                    if (this.impromptuTasks.length > 0) return;
                }
            }
            
            // If no more tasks, sleep until next tranch
            if(!Array.isArray(this.scheduledTasks) || this.scheduledTasks.length === 0){
                this.logger.info(`All batches empty, sleeping until next tranch`);
                await this.sleep('long_sleep');
                // If sleep was interrupted for an impromptu task, re-enter to process it first
                if (this.impromptuTasks.length > 0) return;
            }

            // Check if we've reached end of day (midnight)
            if(this.scheduledTasks.length === 0 && this.impromptuTasks.length === 0 && this.timeBoundTasks.length === 0){
                const now = new Date();
                const midnight = new Date(now);
                midnight.setHours(24, 0, 0, 0); // Next midnight
                const msUntilMidnight = midnight - now;
                
                this.logger.info('No scheduled tasks left to complete - entering idle state until midnight', {
                    currentTime: now.toISOString(),
                    nextMidnight: midnight.toISOString(),
                    msUntilMidnight: msUntilMidnight
                });

                // Notify UI that worker is idle
                if(parentPort) {
                    parentPort.postMessage({type: 'stateChange', state: {status: 'idle', message: 'All tasks complete - idle until midnight'}});
                }
                
                // Wait until midnight using interruptible timeout so impromptu tasks can wake us
                const promise = this.timeoutHandler.createProcessorPromise(msUntilMidnight, msUntilMidnight);
                const result = await promise;
                
                // If interrupted for an impromptu task, re-enter processing loop
                if (result === 'interrupted' || this.impromptuTasks.length > 0) {
                    this.logger.info('Idle wait interrupted - checking for impromptu tasks', {
                        impromptuTasks: this.impromptuTasks.length
                    });
                    return;
                }
                
                this.logger.info('Reached end of day - initiating daily shutdown');
                this.shutdown();
                return;
            }
                
             // Process impromptu tasks first (highest priority)
            if (this.impromptuTasks.length > 0) {
                const task = this.impromptuTasks.shift();
                await executeTask(task, this);
            }
            // Then process scheduled tasks
            else if (Array.isArray(this.scheduledTasks) && this.scheduledTasks.length > 0 && 
                     Array.isArray(this.scheduledTasks[0]) && this.scheduledTasks[0].length > 0) {
                
                // Track tranche start time for runtime duration enforcement
                if (!this.trancheStartTime) {
                    this.trancheStartTime = Date.now();
                }
                
                // Runtime tranche time limit: if this tranche has been running longer
                // than maxLength, end it early to stay within the daily time window.
                const maxLengthMs = (config.tranch?.maxLength || 150) * 60 * 1000;
                const trancheElapsed = Date.now() - this.trancheStartTime;
                if (trancheElapsed > maxLengthMs) {
                    const remaining = this.scheduledTasks[0].length;
                    this.logger.info(`Tranche time limit reached (${Math.round(trancheElapsed / 60000)}min > ${config.tranch?.maxLength || 150}min), ending with ${remaining} tasks remaining`);
                    this.scheduledTasks[0] = [];
                }
                
                const originalBatchSize = this.scheduledTasks[0].length; // Size before shift
                
                if (this.scheduledTasks[0].length > 0) {
                    const task = this.scheduledTasks[0].shift();
                    await executeTask(task, this);
                    
                    // Early-exit: occasionally end tranch at 80-95% completion
                    const earlyExitThreshold = config.tranch?.earlyExitThreshold || 0.80;
                    const earlyExitChance = config.tranch?.earlyExitChance || 0.12;
                    if (this.scheduledTasks[0] && this.scheduledTasks[0].length > 0) {
                        const completionPercent = 1 - (this.scheduledTasks[0].length / originalBatchSize);
                        if (completionPercent >= earlyExitThreshold && Math.random() < earlyExitChance) {
                            const skipped = this.scheduledTasks[0].length;
                            this.logger.info(`Early tranch exit at ${(completionPercent * 100).toFixed(0)}% completion, skipping ${skipped} remaining tasks`);
                            this.scheduledTasks[0] = [];
                        }
                    }
                }
                
                // If we just emptied this batch (completed a tranch), handle transition
                if (this.scheduledTasks[0] && this.scheduledTasks[0].length === 0) {
                    this.scheduledTasks.shift(); // Remove completed batch
                    this.trancheStartTime = null; // Reset for next tranche
                    // If more batches remain, sleep between tranches
                    if (this.scheduledTasks.length > 0) {
                        this.logger.info(`Tranch complete, sleeping between tranches (${this.scheduledTasks.length} batches remaining)`);
                        await this.sleep('long_sleep');
                    }
                }
            }



        } catch (e) {
            this.logger.error(`Error processing tasks:`, {
                error: e.message,
                stack: e.stack,
                impromptuTasksLength: this.impromptuTasks?.length,
                scheduledTasksLength: this.scheduledTasks?.length,
                scheduledTasksType: Array.isArray(this.scheduledTasks) ? 'array' : typeof this.scheduledTasks
            });
        } finally {
            this.processingQueue = false;
            
            // If there are more tasks or still running, trigger processing again
            if ((this.scheduledTasks.length > 0 || this.impromptuTasks.length > 0 || this.timeBoundTasks.length > 0) && this.running) {
                setImmediate(() => this.triggerTaskProcessing());
            }
        }
    }



    setupDateOverride(testDate) {
        const worker = this;
        const originalDate = this.OriginalDate;
        
        // Create a mock Date constructor
        global.Date = function(...args) {
            // If called with no arguments, return the test date
            if (args.length === 0) {
                return new originalDate(testDate);
            }
            // If called with arguments, use normal Date behavior
            return new originalDate(...args);
        };
        
        // Copy static methods from original Date
        Object.setPrototypeOf(global.Date, originalDate);
        global.Date.prototype = originalDate.prototype;
        
        // Override Date.now() to return test timestamp
        global.Date.now = function() {
            return new originalDate(testDate).getTime();
        };
        
        // Copy other static methods
        global.Date.UTC = originalDate.UTC;
        global.Date.parse = originalDate.parse;
        
        this.logger.info(`Date override installed: all Date calls will use ${testDate}`);
    }
    
    getCurrentDate() {
        // If test date is set, return it; otherwise return real current time
        if (this.date) {
            return new this.OriginalDate(this.date);
        }
        return new this.OriginalDate();
    }
    
    advanceTime(milliseconds) {
        // Advance the test date by the specified amount
        if (this.date) {
            const currentTestDate = new this.OriginalDate(this.date);
            currentTestDate.setTime(currentTestDate.getTime() + milliseconds);
            this.date = currentTestDate.toISOString();
            this.setupDateOverride(this.date);
            this.logger.info(`Test date advanced by ${milliseconds}ms to ${this.date}`);
        }
    }

    async shutdown() {
        this.logger.info(`Worker ${this.id} beginning graceful shutdown...`);
        this.isShuttingDown = true;
        this.running = false;

        // Notify UI of shutdown in progress
        if(parentPort) {
            parentPort.postMessage({type: 'stateChange', state: {status: 'shutting_down', message: 'Graceful shutdown in progress'}});
        }
        
        // Interrupt any active timeout handlers
        if (this.timeoutHandler) {
            try {
                this.timeoutHandler.interrupt();
            } catch (error) {
                this.logger.warn('Error interrupting timeout handler during shutdown', { error: error.message });
            }
        }
        
        // Wait for active operations to complete (with timeout)
        if (this.activeOperations.length > 0) {
            this.logger.info(`Waiting for ${this.activeOperations.length} active operations to complete`);
            
        // Wait up to 30 seconds for operations to complete
            const timeout = setTimeout(() => {
                this.logger.warn(`Forcing shutdown with ${this.activeOperations.length} operations still active`);
                this.activeOperations.clear();
            }, 30000);
            
            // Check every 100ms if operations are complete
            while (this.activeOperations.length > 0) {
                await new Promise(resolve => setTimeout(resolve, 100));
            }
            
            clearTimeout(timeout);
        }
        
        // Perform final cleanup and close connections
        try {
            // Restore original Date if it was overridden
            if (this.date) {
                global.Date = this.OriginalDate;
                this.logger.info('Date override removed, restored original Date');
            }
            
            // Sync notifications from SQLite to PostgreSQL before cleanup
            this.logger.info('Syncing notifications to PostgreSQL before shutdown');
            try {
                if (typeof this.notificationSync === 'function') {
                    await this.notificationSync();
                } else {
                    this.logger.warn('notificationSync not available during shutdown');
                }
            } catch (syncError) {
                this.logger.error('Failed to sync notifications during shutdown', {
                    error: syncError.message,
                    stack: syncError.stack
                });
                // Continue with shutdown even if sync fails
            }
            
            // Skip apiCleanup on Sunday shutdown - weekly reset already happened
            if(this.testId && this.date && this.date.getDay() === 0){
                this.logger.info('Sunday shutdown: Skipping apiCleanup to preserve weekly counter reset');
            } else {
                await this.apiCleanup();
            }
            
            // Clear any remaining task arrays
            this.scheduledTasks = [];
            this.impromptuTasks = [];
            this.timeBoundTasks = [];
            this.clearTimeBoundWatch();
            this.currentTask = null;
            
            // Close SQLite connection
            if (this.sqlite) {
                this.sqlite.close();
                this.logger.info('SQLite connection closed');
            }
            
            this.logger.info(`Worker ${this.id} shutdown complete`);
            
            // Send shutdown confirmation
            parentPort.postMessage({
                type: "shutdownComplete",
                testId: this.testId ? this.testId : null,
                workerId: this.id
            });
            
            // Close logger transports LAST to prevent memory leaks
            // Must be after all logging is complete
            if (this.logger && typeof this.logger.close === 'function') {
                await this.logger.close();
            }
        } catch (error) {
            this.logger.error(`Error during worker shutdown:`, error);
            
            // Send shutdown error
            parentPort.postMessage({
                type: "shutdownError",
                workerId: this.id,
                testId: this.testId ? this.testId : null,
                error: error.message
            });
            
            // Close logger even on error
            if (this.logger && typeof this.logger.close === 'function') {
                await this.logger.close();
            }
        }
    }

    // sleep() is bound from coreMethods/sleep.js via WorkerInitializer

    async testJob(){
        try{
            let delayMin = 3000;
            let delayMax = 7000
            this.sendNotification(`starting test job at ${new Date().toISOString()}, waiting ${delayMin}-${delayMax}ms on average`);
            for(let i=0; i<6; i++){
                  let timeoutPromise = this.timeoutHandler.createProcessorPromise(delayMin, delayMax);
                   let timeoutRes = await timeoutPromise;
            this.sendNotification(`done will loop stage: ${i+1} at ${new Date().toISOString()}`);
            }
            this.sendNotification(`test job complete at ${new Date().toISOString()}`);
            throw new Error('Test job error simulation');
          
        }catch(e){
            this.createIncident('error', 'Test Job Error', `An error occurred during the test job: ${e.message}`, { stack: e.stack });
            this.pause('Pausing worker due to test job error')
        }
        

    }

    async wakeup(waitingTime) {
        this.logger.info(`Worker wakeup initiated`, {
            waitTime: waitingTime,
            waitTimeFormatted: waitingTime < 1000 ? `${waitingTime}ms` : `${(waitingTime/1000).toFixed(2)}s`
        });
        
        const startTime = Date.now();
        
        try {
            // Use the timeout handler for interruptible waits
            if (!this.timeoutHandler) {
                this.timeoutHandler = new (require('./utilities/methods/coreMethods/timeoutClass').TimeoutClass)(this.logger, (msg) => this.sendNotification(msg));
            }
            
            const promise = this.timeoutHandler.createProcessorPromise(waitingTime, waitingTime);
            const result = await promise;
            
            const actualDuration = Date.now() - startTime;
            
            if (result === 'interrupted') {
                this.logger.info(`Worker wakeup interrupted`, {
                    requested: waitingTime,
                    actual: actualDuration,
                    percentComplete: ((actualDuration / waitingTime) * 100).toFixed(1) + '%'
                });
                return { success: false, interrupted: true };
            }
            
            this.logger.info(`Worker wakeup completed successfully`, {
                requested: waitingTime,
                actual: actualDuration,
                difference: actualDuration - waitingTime
            });
            
            return { success: true };
        } catch (error) {
            const actualDuration = Date.now() - startTime;
            this.logger.error(`Worker wakeup error`, {
                error: error.message,
                requested: waitingTime,
                actual: actualDuration
            });
            return { success: false, error: error.message };
        }
    }
}

// Initialize worker instance and setup message handlers
const processor = new ClientWorker();
setupMessageHandlers(processor);
