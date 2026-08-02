const { Worker } = require('worker_threads');
const path = require('path');
const {createId} = require('@paralleldrive/cuid2')
const config = require('@config');
const { AppLogger } = require('../utilities/winston/winston');
const { updateRecord } = require('../utilities/database/postgres/queries/CorePgCRUD');
const { unseedFullTestData } = require('../routes/globalTestUtilities/seedUtilities/seedDb');
const globalTestRouter = require('../routes/globalTest');
const { time } = require('console');
const { cleanupGlobalTest } = globalTestRouter;


class WorkerManager {
    constructor(io){
        this.processes = new Map();
        this.tasks = new Map()
        this.io = io
        this.logger = new AppLogger({...config.winston, logDir: `${config.winston.logDir}/manager`});
        this.isShuttingDown = false;
        this._notificationCallbacks = new Map();

        // Setup signal handlers for graceful shutdown
        // process.on('SIGTERM', this.handleShutdownSignal.bind(this));
        // process.on('SIGINT', this.handleShutdownSignal.bind(this));
    }

    emitWorkerEvent(workspaceId, mediaAccountId, type, data = {}) {
        if (!this.io || !workspaceId) return;

        this.io.to(`workspace_${workspaceId}`).emit('worker:event', {
            mediaAccount: String(mediaAccountId),
            id: String(mediaAccountId),
            type,
            data,
            workspaceId: String(workspaceId),
            timestamp: new Date().toISOString()
        });
    }

    emitWorkerEventToUser(userId, workspaceId, mediaAccountId, type, data = {}) {
        if (!this.io || !userId) return;

        this.io.to(`user_${userId}`).emit('worker:event', {
            mediaAccount: String(mediaAccountId),
            id: String(mediaAccountId),
            type,
            data,
            workspaceId: String(workspaceId),
            userId: String(userId),
            timestamp: new Date().toISOString()
        });
    }

    


    createProcess(clntAccntObj, testObj = null, options = {}){

        this.logger.info(`Creating process for account ${clntAccntObj.providerId}`, {
            mediaAccountId: clntAccntObj.id,
            workspaceId: clntAccntObj.workspaceId,
            provider: clntAccntObj.provider
        })
        
        if(this.processes.has(clntAccntObj.providerId)){
            this.logger.warn(`process already exists ${clntAccntObj.providerId}`)
            return {id: '0', status: 'blocked', message: `Process with ID ${clntAccntObj.providerId} already exists`};
        }
        //define worker properties

        let id = clntAccntObj.providerId
        let workspaceId = clntAccntObj.workspaceId
        let provider = clntAccntObj.provider
        let state = {status: 'idle', tasks: [], message: "idle"}

        
        const worker = new Worker(path.resolve(__dirname, 'worker.js'));
        this.logger.info(`Worker created: ${worker.threadId}`);

        const workerProcess = {
                worker,
                id,
                mediaAccountID: clntAccntObj.id, // Use the actual MediaAccount ID from the database
                workspaceId,
                provider,
                state,
                isReady: false, // Track if worker is fully initialized
                // Store event handlers for cleanup
                errorHandler: null,
                messageHandler: null
            };

        // Create named handlers for proper cleanup
        workerProcess.errorHandler = (err) => {
            this.logger.error(`Worker ${id} error:`, err);

            // If this is a test worker, handle restart
            if(testObj) {
                // testObj could be a string (taskId) or an object
                const taskId = typeof testObj === 'string' ? testObj : testObj.id;
                const testTask = this.tasks.get(taskId);
                if(testTask && testTask.dayCounter < testTask.daysToSimulate) {
                    this.logger.warn(`Test worker crashed on day ${testTask.dayCounter + 1}, will restart after 5 seconds`, {
                        dayCounter: testTask.dayCounter,
                        daysToSimulate: testTask.daysToSimulate
                    });
                    setTimeout(() => {
                        this.logger.info(`Restarting test worker for day ${testTask.dayCounter + 1}`);
                        this.createProcess(testTask.accountObj, testTask.id);
                    }, 5000);
                }
            }
            };

        workerProcess.messageHandler = (message) => {
            // Log EVERY message received from worker
            this.logger.info('MANAGER RECEIVED MESSAGE FROM WORKER', {
                workerId: workerProcess.id,
                messageType: message.type,
                messageKeys: Object.keys(message || {}),
                hasTaskId: !!(message.taskId || message.id),
                taskId: message.taskId || message.id || 'none'
            });
            
            let task;
            switch (message.type) {

                case "workerReady": {
                    workerProcess.isReady = true;

                    this.logger.info(`Worker ${id} is ready and initialized`);
                    break;
                }

                case "stateChange": {
                    workerProcess.state = message.state
                    this.emitWorkerEvent(
                        workerProcess.workspaceId,
                        workerProcess.mediaAccountID,
                        'status',
                        {
                            status: message.state.status,
                            message: message.state.message,
                            state: message.state
                        }
                    );
                    break;
                }

                case "notification": {
                        this.emitWorkerEvent(
                            workerProcess.workspaceId,
                            workerProcess.mediaAccountID,
                            'notification',
                            {
                                notification: message.notification,
                                message: message.notification,
                                timestamp: message.timestamp
                            }
                        );
                    break;
                }

                case "getTask": {
                        const taskId = message.taskId 
                        task = this.tasks.get(taskId);
                        
                        // Check if worker is ready before sending task
                        if (!workerProcess.isReady) {
                            this.logger.warn(`Worker ${workerProcess.id} not ready yet, cannot send task ${taskId}`);
                            if (task) {
                                task.assigned = false;
                            }
                            // Send taskError back through worker
                            workerProcess.worker.postMessage({
                                type: 'taskError',
                                taskId: taskId,
                                error: 'Worker not ready yet'
                            });
                            break;
                        }
                        
                        if(task && !task.assigned){
                            task.assigned = true;
                            // eslint-disable-next-line no-unused-vars
                            const {promise, ...coreParams} = task;
                            workerProcess.worker.postMessage({ type: 'getTask', task: coreParams });   
                        } else if (!task) {
                            this.logger.error(`Task not found: ${taskId}`);
                        }
                    break;
                }

                case "test_run_done": {
                    this.logger.info(`Worker ${workerProcess.id} completed test run for testId: ${message.testId}`, {
                        workerId: message.workerId,
                        testId: message.testId,
                        simDate: message.simDate
                    });
                    workerProcess.worker.postMessage({
                        type: 'shutdown',
                        simDate: message.simDate,
                        testId: message.testId
                    });
                    break;
                }

                case "postCompleted": {
                    this.emitWorkerEvent(
                        workerProcess.workspaceId,
                        message.mediaAccountId || workerProcess.mediaAccountID,
                        'post_updated',
                        { action: 'completed', postId: message.postId }
                    );
                    this.logger.info('Emitted post_updated after successful post creation', {
                        workspaceId: workerProcess.workspaceId,
                        mediaAccountId: message.mediaAccountId || workerProcess.mediaAccountID,
                        postId: message.postId
                    });
                    break;
                }

                case "taskComplete": {
                        //{taskId: string, data: obj}
                        const completedTaskId = message.taskId || message.id;
                        
                        this.logger.info('MANAGER RECEIVED taskComplete message', {
                            workerId: workerProcess.id,
                            taskId: completedTaskId,
                            messageKeys: Object.keys(message),
                            hasData: !!message.data,
                            dataType: typeof message.data,
                            dataLength: Array.isArray(message.data) ? message.data.length : 'not_array'
                        });
                        
                        task = this.tasks.get(completedTaskId);
                        
                        this.logger.info('Task lookup result', {
                            taskId: completedTaskId,
                            taskFound: !!task,
                            totalTasksInMap: this.tasks.size,
                            allTaskIds: Array.from(this.tasks.keys())
                        });
                        
                        if (!task) {
                            this.logger.error('Task not found in tasks Map', {
                                taskId: completedTaskId,
                                availableTasks: Array.from(this.tasks.keys()),
                                tasksCount: this.tasks.size
                            });
                            break;
                        }
                        
                        if (task) {
                            // Don't process or delete test tasks here - they have their own lifecycle
                            if (task.daysToSimulate !== undefined) {
                                this.logger.warn(`Ignoring taskComplete for test task ${completedTaskId}`);
                                break;
                            }
                            
                            task.data = message.data;
                            
                            // Emit result directly to client via WebSocket
                            this.logger.info('Task completed - emitting to client', {
                                taskId: completedTaskId,
                                uuid: task.uuid,
                                userId: task.user,
                                taskType: task.task,
                                dataType: typeof message.data,
                                dataIsArray: Array.isArray(message.data),
                                dataLength: Array.isArray(message.data) ? message.data.length : 'not_array'
                            });
                            
                            // Emit based on task type
                            this.logger.info('About to switch on task.task', {
                                taskType: task.task,
                                taskId: task.id,
                                uuid: task.uuid,
                                userId: task.user
                            });
                            
                            switch (task.task) {
                                case 'linkedin_search_id': {
                                    const emitPayload = {
                                        uuid: task.uuid,
                                        status: 'results',
                                        items: message.data || []
                                    };
                                    
                                    this.logger.info('EMITTING search_linkedin_id_response', {
                                        room: `user_${task.user}`,
                                        userId: task.user,
                                        uuid: task.uuid,
                                        itemsCount: emitPayload.items.length,
                                        payload: emitPayload,
                                        ioExists: !!this.io,
                                        ioToExists: !!this.io.to
                                    });
                                    
                                    this.emitWorkerEventToUser(
                                        task.user,
                                        workerProcess.workspaceId,
                                        workerProcess.mediaAccountID,
                                        'search_linkedin_id_response',
                                        emitPayload
                                    );
                                    
                                    this.logger.info('search_linkedin_id_response EMITTED successfully', {
                                        uuid: task.uuid,
                                        room: `user_${task.user}`
                                    });
                                }
                                break;
                                case 'sn_people_search': {
                                    this.emitWorkerEventToUser(
                                        task.user,
                                        workerProcess.workspaceId,
                                        workerProcess.mediaAccountID,
                                        'sn_people_search_response',
                                        {
                                            uuid: task.uuid,
                                            status: 'results',
                                            data: message.data || { results: [], cursor: null }
                                        }
                                    );
                                }
                                break;
                                case 'c_post_search': {
                                    this.emitWorkerEventToUser(
                                        task.user,
                                        workerProcess.workspaceId,
                                        workerProcess.mediaAccountID,
                                        'c_post_search_response',
                                        {
                                            uuid: task.uuid,
                                            status: 'results',
                                            data: message.data || { results: [], cursor: null }
                                        }
                                    );
                                }
                                break;
                                case 'c_people_search': {
                                    this.emitWorkerEventToUser(
                                        task.user,
                                        workerProcess.workspaceId,
                                        workerProcess.mediaAccountID,
                                        'c_people_search_response',
                                        {
                                            uuid: task.uuid,
                                            status: 'results',
                                            data: message.data || { results: [], cursor: null }
                                        }
                                    );
                                }
                                break;
                                case 'c_company_search': {
                                    this.emitWorkerEventToUser(
                                        task.user,
                                        workerProcess.workspaceId,
                                        workerProcess.mediaAccountID,
                                        'c_company_search_response',
                                        {
                                            uuid: task.uuid,
                                            status: 'results',
                                            data: message.data || { results: [], cursor: null }
                                        }
                                    );
                                }
                                break;
                                case "invite_test":
                                    this.emitWorkerEventToUser(
                                        task.user,
                                        workerProcess.workspaceId,
                                        workerProcess.mediaAccountID,
                                        'invite_test_response',
                                        {
                                            uuid: task.uuid,
                                            status: 'results',
                                            data: message.data
                                        }
                                    );
                                break;
                                case "connection_request":
                                    this.emitWorkerEventToUser(
                                        task.user,
                                        workerProcess.workspaceId,
                                        workerProcess.mediaAccountID,
                                        'connection_request_response',
                                        {
                                            uuid: task.uuid,
                                            status: 'results',
                                            data: message.data
                                        }
                                    );
                                break;
                                case "preview_connection_request":
                                    this.emitWorkerEventToUser(
                                        task.user,
                                        workerProcess.workspaceId,
                                        workerProcess.mediaAccountID,
                                        'preview_connection_request_response',
                                        {
                                            uuid: task.uuid,
                                            status: 'results',
                                            data: message.data
                                        }
                                    );
                                break;
                                default: {
                                    this.logger.warn(`No emit handler for task type: ${task.task}`);
                                }
                            }
                            
                            // Clean up task (but not test tasks)
                            this.tasks.delete(completedTaskId);
                        }
                    break;
                }

                case "taskError": {
                         const errorTaskId = message.taskId || message.id;
                         task = this.tasks.get(errorTaskId);
                         if (task) {
                            task.error = message.error;
                            
                            // Emit error directly to client via WebSocket
                            this.logger.error('Task failed - emitting error to client', {
                                taskId: errorTaskId,
                                uuid: task.uuid,
                                userId: task.user,
                                taskType: task.task,
                                error: message.error
                            });
                            
                            // Emit based on task type
                            switch (task.task) {
                                case 'linkedin_search_id': {
                                    this.emitWorkerEventToUser(
                                        task.user,
                                        workerProcess.workspaceId,
                                        workerProcess.mediaAccountID,
                                        'search_linkedin_id_response',
                                        {
                                            uuid: task.uuid,
                                            status: 'error',
                                            message: message.error || 'Task execution failed'
                                        }
                                    );
                                    break;
                                }
                                case 'sn_people_search': {
                                    this.emitWorkerEventToUser(
                                        task.user,
                                        workerProcess.workspaceId,
                                        workerProcess.mediaAccountID,
                                        'sn_people_search_response',
                                        {
                                            uuid: task.uuid,
                                            status: 'error',
                                            message: message.error || 'Task execution failed'
                                        }
                                    );
                                    break;
                                }
                                case 'c_post_search': {
                                    this.emitWorkerEventToUser(
                                        task.user,
                                        workerProcess.workspaceId,
                                        workerProcess.mediaAccountID,
                                        'c_post_search_response',
                                        {
                                            uuid: task.uuid,
                                            status: 'error',
                                            message: message.error || 'Task execution failed'
                                        }
                                    );
                                    break;
                                }
                                case 'c_people_search': {
                                    this.emitWorkerEventToUser(
                                        task.user,
                                        workerProcess.workspaceId,
                                        workerProcess.mediaAccountID,
                                        'c_people_search_response',
                                        {
                                            uuid: task.uuid,
                                            status: 'error',
                                            message: message.error || 'Task execution failed'
                                        }
                                    );
                                    break;
                                }
                                case 'c_company_search': {
                                    this.emitWorkerEventToUser(
                                        task.user,
                                        workerProcess.workspaceId,
                                        workerProcess.mediaAccountID,
                                        'c_company_search_response',
                                        {
                                            uuid: task.uuid,
                                            status: 'error',
                                            message: message.error || 'Task execution failed'
                                        }
                                    );
                                    break;
                                }
                                case 'connection_request': {
                                    this.emitWorkerEventToUser(
                                        task.user,
                                        workerProcess.workspaceId,
                                        workerProcess.mediaAccountID,
                                        'connection_request_response',
                                        {
                                            uuid: task.uuid,
                                            status: 'error',
                                            message: message.error || 'Task execution failed'
                                        }
                                    );
                                    break;
                                }
                                case 'preview_connection_request': {
                                    this.emitWorkerEventToUser(
                                        task.user,
                                        workerProcess.workspaceId,
                                        workerProcess.mediaAccountID,
                                        'preview_connection_request_response',
                                        {
                                            uuid: task.uuid,
                                            status: 'error',
                                            message: message.error || 'Task execution failed'
                                        }
                                    );
                                    break;
                                }
                                default: {
                                    this.logger.warn(`No error emit handler for task type: ${task.task}`);
                                }
                            }
                            
                            // Clean up task
                            this.tasks.delete(errorTaskId);
                         }
                    break;
                }


                case "taskRejected": {
                        const rejectedTaskId = message.taskId || message.id;
                        task = this.tasks.get(rejectedTaskId);
                        if (task) {
                            task.assigned = false;

                            const rejectionMessage = message.reason || 'Task rejected';
                            switch (task.task) {
                                case 'preview_connection_request': {
                                    this.emitWorkerEventToUser(
                                        task.user,
                                        workerProcess.workspaceId,
                                        workerProcess.mediaAccountID,
                                        'preview_connection_request_response',
                                        {
                                            uuid: task.uuid,
                                            status: 'error',
                                            message: rejectionMessage
                                        }
                                    );
                                    break;
                                }
                                default:
                                    break;
                            }

                            this.tasks.delete(rejectedTaskId);
                        }
                        workerProcess.worker.postMessage({
                            type: 'taskRejected',
                            taskId: rejectedTaskId
                        })
                    break;
                }


                case "shutdownComplete": {
                    if (this.isShuttingDown) {
                        console.log(`[${new Date().toISOString()}] Worker ${workerProcess.id} shutdown complete - cleaning up`);
                    } else {
                        this.logger.info(`Worker ${workerProcess.id} shutdown complete - cleaning up`);
                    }
                    
                    
                    
                    this._cleanupWorker(workerProcess);
                    this.processes.delete(workerProcess.id);
                    this.emitWorkerEvent(
                        workerProcess.workspaceId,
                        workerProcess.mediaAccountID,
                        'status',
                        { status: 'process shutdown' }
                    );
                    if(message.testId){
                        let testTask = this.tasks.get(message.testId);
                        if(testTask){
                            testTask.dayCounter++;
                            testTask.simDateVar.setDate(testTask.simDateVar.getDate() + 1)
                            this.logger.info(`Test day ${testTask.dayCounter} complete`, {
                                testId: message.testId,
                                dayCounter: testTask.dayCounter,
                                daysToSimulate: testTask.daysToSimulate,
                                simDate: testTask.simDateVar.toISOString()
                            });
                            
                            // Compare dayCounter to daysToSimulate to determine if test is complete
                            if(testTask.dayCounter >= testTask.daysToSimulate){
                                this.logger.info('Test run complete, cleaning up test data', {
                                    dayCounter: testTask.dayCounter,
                                    daysToSimulate: testTask.daysToSimulate
                                });
                               (async () => {
                                    try {
                                        // Generate test report before cleanup
                                        await this.generateTestReport(testTask.accountObj.providerId);
                                        
                                        await unseedFullTestData(testTask.accountObj.id);
                                        this.tasks.delete(message.testId);
                                        cleanupGlobalTest(); // Remove 'global' from activeTests set
                                        this.logger.info('Test data cleanup complete');
                                    } catch(err) {
                                        this.logger.info(`Error during test data cleanup for testId: ${testTask.accountObj.id}`)
                                        this.logger.error('Failed to cleanup test data:', err);
                                        // Even on error, cleanup the activeTests set so new tests can run
                                        cleanupGlobalTest();

                                        throw new Error('Test data cleanup failed');
                                    }
                                })();
                            } else {
                                this.logger.info(`Starting next test day: ${testTask.dayCounter + 1}/${testTask.daysToSimulate}`);
                                this.createProcess(testTask.accountObj, testTask.id);
                            }
                        } else {
                            this.logger.info(`Test task not found for testId: ${message.testId} (likely already cleaned up)`);
                        }
                    }
                    
                    
                break;
                }

                case "shutdownError": {
                    this.logger.error(`Worker ${workerProcess.id} shutdown error: ${message.error}`);
                break;
                }

                case "error": {
                    this.logger.error(`Worker ${workerProcess.id} reported error: ${message.error}`);
                break;
                }

                case "notificationsResponse": {
                    const cb = this._notificationCallbacks.get(message.requestId);
                    if (cb) {
                        clearTimeout(cb.timeout);
                        this._notificationCallbacks.delete(message.requestId);
                        cb.resolve(message.notifications || []);
                    }
                    break;
                }

                default:
                        this.logger.warn(`Message type of ${message.type} not handled`, {
                            workerId: workerProcess.id,
                            messageType: message.type,
                            messageKeys: Object.keys(message || {}),
                            message: message
                        });
                }
        };

        // Attach event listeners
        worker.on('error', workerProcess.errorHandler);
        worker.on('message', workerProcess.messageHandler);

        // If testObj is a string (taskId), look up the actual task object
        let taskObject = null;
        if (testObj) {
            if (typeof testObj === 'string') {
                taskObject = this.tasks.get(testObj);
                if (!taskObject) {
                    this.logger.error(`Test task not found for taskId: ${testObj}`);
                }
            } else {
                taskObject = testObj;
            }
        }

        worker.postMessage({
            type: 'start',
            account: clntAccntObj,
            testObj : taskObject,
            options: {
                isDailyRestart: options.isDailyRestart === true
            }
        });

            this.processes.set(id, workerProcess);
            return workerProcess; 

        }

    async startWorkers(options = {}){
        if(this.isShuttingDown){
            this.logger.warn('System is shutting down, cannot start new workers');
            return;
        }
        if(config.paused){
            this.logger.warn('processes are paused')
        }

        // MEMORY LEAK FIX: Check if workers are already initialized
        if(this.processes.size > 0){
            this.logger.info(`Workers already initialized (${this.processes.size} workers running). Skipping re-initialization.`);
            return;
        }

        try{
            // Use direct pool query to avoid column name casing issues
            // EXCLUDE test workers (providerId starts with 'test-provider-')
            const { pool } = require('../utilities/database/postgres/pool');
            const result = await pool.query(
                'SELECT * FROM "MediaAccount" WHERE "subscriptionStatus" = $1 AND "providerId" NOT LIKE $2', 
                ['active', 'test-provider-%']
            );
            const clientAccounts = { rows: result.rows };
            
            this.logger.info(`Found ${clientAccounts.rows.length} active accounts to initialize workers for (test workers excluded)`);
            
            for(const account of clientAccounts.rows){
                if(account.processUrl === config.servicesUrl){
                    this.createProcess(account, null, options)
                    
                } else if(!account.processUrl){
                    try{
                        let processUrl = config.servicesUrl
                        let results = await updateRecord('MediaAccount', account.id, {processUrl: processUrl}, this.logger)
                        if(results){
                            this.logger.info(`Updated processUrl for account ${account.id}`)
                            this.createProcess(account, null, options)
                        }

                    }catch(err){
                        this.logger.error(`Failed to update processUrl for account ${account.id}`, err)
                    }
                    
                }
            }

            this.logger.info(`Worker initialization complete. ${this.processes.size} workers created.`);

        }catch(err){
            this.logger.error('Failed to start workers', err);
            throw err
        }
    }

    async globalWorkerTest(daysToSimulate, clntAccntObj, testStartDate = null){
        let taskId = createId();

        const startDate = testStartDate || new Date();
        startDate.setHours(0, 0, 0, 0);

        let task = {
                id: taskId,
                worker: clntAccntObj.providerId,
                accountObj: clntAccntObj,
                startdate: startDate,
                simDateVar: startDate,
                daysToSimulate: daysToSimulate,
                dayCounter: 0,
            };
        this.tasks.set(taskId, task);

        this.logger.info(`Starting global worker test`, {
            testId: taskId,
            daysToSimulate,
            accountId: clntAccntObj.id,
            providerId: clntAccntObj.providerId
        });

        this.createProcess(clntAccntObj, taskId);
    }

    // Cleanup orphaned test workers that remain after server restart
    async cleanupOrphanedTestWorkers() {
        this.logger.info('🧹 cleanupOrphanedTestWorkers() called', {
            stack: new Error().stack.split('\n').slice(1, 4).join('\n')
        });
        try {
            const { pool } = require('../utilities/database/postgres/pool');
            const { deleteManyRecords } = require('../utilities/database/postgres/queries/CorePgCRUD');
            
            // Find all test MediaAccounts (providerId starts with 'test-provider-')
            const result = await pool.query(
                'SELECT * FROM "MediaAccount" WHERE "providerId" LIKE $1',
                ['test-provider-%']
            );
            
            if (result.rows.length === 0) {
                this.logger.info('No orphaned test workers found');
                return { cleaned: 0, details: [] };
            }

            this.logger.info(`Found ${result.rows.length} test workers to evaluate`);
            
            const orphaned = [];
            const active = [];
            
            // Check each test worker
            for (const account of result.rows) {
                // Check if this worker has an active task (check by both account id and providerId)
                // This ensures we don't cleanup workers during the brief moment between shutdown and restart
                const hasActiveTask = Array.from(this.tasks.values()).some(
                    task => task.accountObj.id === account.id || task.worker === account.providerId
                );
                
                // Check if this worker has a running process
                const hasRunningProcess = this.processes.has(account.providerId);
                
                if (!hasActiveTask && !hasRunningProcess) {
                    orphaned.push(account);
                    this.logger.info(`Test worker ${account.providerId} identified as orphaned`, {
                        hasTask: hasActiveTask,
                        hasProcess: hasRunningProcess,
                        accountId: account.id,
                        providerId: account.providerId,
                        totalTasks: this.tasks.size,
                        totalProcesses: this.processes.size
                    });
                } else {
                    active.push(account);
                    this.logger.info(`Test worker ${account.providerId} is active`, {
                        hasTask: hasActiveTask,
                        hasProcess: hasRunningProcess,
                        accountId: account.id,
                        providerId: account.providerId
                    });
                }
            }
            
            if (orphaned.length === 0) {
                this.logger.info(`All ${active.length} test workers are active`);
                return { cleaned: 0, active: active.length, details: [] };
            }
            
            this.logger.info(`Cleaning up ${orphaned.length} orphaned test workers`);
            
            const cleanupDetails = [];
            
            // Delete orphaned test workers and their data
            for (const account of orphaned) {
                try {
                    const { unseedFullTestData } = require('../routes/globalTestUtilities/seedUtilities/seedDb');
                    await unseedFullTestData(account.id);
                    
                    cleanupDetails.push({
                        mediaAccountId: account.id,
                        providerId: account.providerId,
                        status: 'cleaned'
                    });
                    
                    this.logger.info(`Cleaned up orphaned test worker: ${account.providerId}`);
                } catch (error) {
                    this.logger.error(`Failed to cleanup test worker ${account.providerId}:`, error);
                    cleanupDetails.push({
                        mediaAccountId: account.id,
                        providerId: account.providerId,
                        status: 'failed',
                        error: error.message
                    });
                }
            }
            
            const successCount = cleanupDetails.filter(d => d.status === 'cleaned').length;
            this.logger.info(`Orphaned test worker cleanup complete: ${successCount}/${orphaned.length} cleaned`);
            
            return {
                cleaned: successCount,
                failed: orphaned.length - successCount,
                active: active.length,
                details: cleanupDetails
            };
            
        } catch (error) {
            this.logger.error('Failed to cleanup orphaned test workers:', error);
            throw error;
        }
    }


    
    getProcessesByWorkspace(workspaceId) {
        return Array.from(this.processes.values())
            .filter(workerProcess => workerProcess.workspaceId === workspaceId)
            .map(workerProcess => ({
                id: workerProcess.id,
                mediaAccountId: workerProcess.mediaAccountID,
                status: workerProcess.state.status,
                message: workerProcess.state.message
            }));
        
    }

    getProcessByMediaAccount(workspaceId, mediaAccountId) {
        const targetMediaAccountId = String(mediaAccountId);

        const workerProcess = Array.from(this.processes.values()).find((process) => (
            String(process.workspaceId) === String(workspaceId)
            && String(process.mediaAccountID) === targetMediaAccountId
        ));

        if (!workerProcess) {
            return null;
        }

        return {
            id: workerProcess.id,
            mediaAccountId: workerProcess.mediaAccountID,
            workspaceId: workerProcess.workspaceId,
            status: workerProcess.state.status,
            message: workerProcess.state.message
        };
    }

    getProcessesByMediaAccounts(workspaceId, mediaAccountIds = []) {
        const requestedIds = new Set((mediaAccountIds || []).map((id) => String(id)));
        if (requestedIds.size === 0) return [];

        return Array.from(this.processes.values())
            .filter((process) => (
                String(process.workspaceId) === String(workspaceId)
                && requestedIds.has(String(process.mediaAccountID))
            ))
            .map((process) => ({
                id: process.id,
                mediaAccountId: process.mediaAccountID,
                workspaceId: process.workspaceId,
                status: process.state.status,
                message: process.state.message
            }));
    }

    shutdown(id){
        const workerProcess = this.processes.get(id);
        if (!workerProcess) {
            return {id: '0', status: 'not_found', message: `Process with id: ${id} not found`}; // Fixed typo in 'message'
        }
        workerProcess.worker.postMessage({ type: 'shutdown'});
        return {id: id, status: 'shutting_down', message: `Process ${id} shutting down`}; // Fixed typo in 'message'
    }

    //for maintenance only, use shutdown message to have the worker shut itself down
    deleteProcess(id) {
        const workerProcess = this.processes.get(id);
        if (!workerProcess) {
            return {id: '0', status: 'not_found', message: `Process with id: ${id} not found`}; // Fixed typo in 'message'
        }
        
        // MEMORY LEAK FIX: Properly cleanup before deletion
        this._cleanupWorker(workerProcess);
        
        this.processes.delete(id);
        return {id: id, status: 'deleted', message: `Process ${id} deleted`}; // Fixed typo in 'message'
    }

    // NEW: Internal cleanup method to prevent memory leaks
    _cleanupWorker(workerProcess) {
        if (!workerProcess) return;
        
        try {
            const { worker, id, errorHandler, messageHandler } = workerProcess;
            
            // Remove event listeners to prevent memory leaks
            if (errorHandler) {
                worker.removeListener('error', errorHandler);
            }
            if (messageHandler) {
                worker.removeListener('message', messageHandler);
            }
            
            // Clean up any pending tasks for this worker
            this._cleanupWorkerTasks(id);
            
            // Terminate the worker thread
            worker.terminate();
            
            // Only log if we're not shutting down (to avoid Winston transport errors)
            if (!this.isShuttingDown) {
                this.logger.info(`Worker ${id} cleaned up successfully`);
            } else {
                console.log(`[${new Date().toISOString()}] Worker ${id} cleaned up successfully`);
            }
        } catch (error) {
            if (!this.isShuttingDown) {
                this.logger.error(`Error cleaning up worker ${workerProcess.id}:`, error);
            } else {
                console.error(`[${new Date().toISOString()}] Error cleaning up worker ${workerProcess.id}:`, error);
            }
        }
    }

    // NEW: Clean up tasks associated with a specific worker
    _cleanupWorkerTasks() {
        const tasksToCleanup = [];
        
        // Find all tasks that might be associated with this worker
        for (const [taskId, task] of this.tasks.entries()) {
            // Skip test tasks - they have their own lifecycle managed in shutdownComplete handler
            if (task.daysToSimulate !== undefined) {
                continue;
            }
            
            // Tasks don't directly store workerId, but we should reject pending promises
            if (!task.assigned || task.error || task.data) {
                // Already completed or errored, can be safely deleted
                tasksToCleanup.push(taskId);
            }
        }
        
        // Clean up identified tasks
        for (const taskId of tasksToCleanup) {
            const task = this.tasks.get(taskId);
            if (task && task.promise) {
                try {
                    task.promise.reject(new Error(`Worker shutdown - task cancelled`));
                } catch {
                    // Promise might already be resolved/rejected
                }
            }
            this.tasks.delete(taskId);
        }
        
        if (tasksToCleanup.length > 0) {
            this.logger.info(`Cleaned up ${tasksToCleanup.length} pending tasks`);
        }
    }

    getProcessStatus(id) {
        // Don't use process.env here, use the id parameter
        const workerProcess = this.processes.get(id);
        if (!workerProcess) {
            return {id: '0', status: 'not_found', message: `Process with id: ${id} not found`}; // Fixed typo in 'message'
        }
        // return workerProcess object 
        return {
            id,
            workspace: workerProcess.workspaceId,
            status: workerProcess.state.status,
            message: workerProcess.state.message
            };
    };

    getProcesses(){
            const processesArray = Array.from(this.processes.values()); // Convert Map to an array
            return processesArray;

    }

    notifyWorker(accountId, submissionType){
            const workerProcess = this.processes.get(accountId);
            if (workerProcess) {
                try {
                    workerProcess.worker.postMessage({ type: "userSubmission", submissionType });
                } catch (error) {
                    this.logger.error(`[${new Date().toISOString()}] Error sending userSubmission message to worker ${accountId}:`, error);
                }
                return {id: accountId, status: 'notified', message: `Process ${accountId} notified`}; // Fixed typo in 'message'
        }else{
            this.logger.warn(`Worker process not found for accountId: ${accountId}`);
            return {id: '0', status: 'not_found', message: `Process with id: ${accountId} not found`}; // Fixed typo in 'message'
        }

    }

    sendFormUpdate(workspaceId, mediaAccountId, action, form, formId, campaignType = null) {
        const targetMediaAccountId = String(mediaAccountId);
        const workerProcess = Array.from(this.processes.values()).find((p) =>
            String(p.workspaceId) === String(workspaceId)
            && String(p.mediaAccountID) === targetMediaAccountId
        );
        if (!workerProcess) {
            this.logger.warn(`No worker process found for mediaAccountId: ${mediaAccountId}`);
            return { status: 'not_found', message: `No worker for mediaAccountId ${mediaAccountId}` };
        }
        try {
            workerProcess.worker.postMessage({ type: 'formUpdate', action, form, formId, campaignType });
            this.logger.info(`Sent formUpdate to worker ${workerProcess.id}`, { action, form, formId, campaignType });
            return { status: 'notified', message: `Worker ${workerProcess.id} notified of ${action} ${form}` };
        } catch (error) {
            this.logger.error(`Error sending formUpdate to worker ${workerProcess.id}:`, error);
            return { status: 'error', message: error.message };
        }
    }

    requestNotifications(mediaAccountId) {
        return new Promise((resolve) => {
            const workerProcess = Array.from(this.processes.values()).find(
                p => String(p.mediaAccountID) === String(mediaAccountId)
            );

            if (!workerProcess || !workerProcess.isReady) {
                resolve([]);
                return;
            }

            const requestId = createId();
            const timeout = setTimeout(() => {
                this._notificationCallbacks.delete(requestId);
                resolve([]);
            }, 5000);

            this._notificationCallbacks.set(requestId, { resolve, timeout });

            try {
                workerProcess.worker.postMessage({ type: 'getNotifications', requestId });
            } catch (err) {
                clearTimeout(timeout);
                this._notificationCallbacks.delete(requestId);
                this.logger.error('Failed to request notifications from worker', { error: err.message });
                resolve([]);
            }
        });
    }

// ...existing code...

async addTask(uuid, taskType, workspaceId, data) {
    if (!uuid || !taskType || !workspaceId) {
        this.logger.error('Missing required fields for task creation', { uuid, taskType, workspaceId });
        return { result: null, error: "Missing required fields: uuid, taskType, or workspaceId", success: false };
    }

    if (!data || typeof data !== 'object') {
        this.logger.error('Invalid data object provided');
        return { result: null, error: "Invalid data object", success: false };
    }

    // Extract userId from data
    const { userId } = data;
    // Suppress userId warning - kept for logging/tracking purposes
    void userId;

    let taskId = createId();
    let x = 0;
    while (this.tasks.has(taskId) && x < 5) {
        taskId = createId();
        x++;
    }
    
    if (this.tasks.has(taskId)) {
        let error = new Error(`duplicate task ID generated: ${taskId}`);
        this.logger.error(`duplicate task ID generated: ${taskId} for workspace: ${workspaceId}`, error);
        return { result: null, error: "Failed to generate unique task ID", success: false };
    }

    let task = {
        id: taskId,
        uuid: uuid,
        user: data.userId || null, 
        task: taskType,
        workspaceId: workspaceId,
        input: null,
        data: null,
        error: null,
        assigned: false,
    };

    this.logger.info('Creating new task', {
        taskId,
        uuid,
        userId: data.userId,
        taskType,
        workspaceId
    });


    switch (taskType) {
        case "linkedin_search_id":
            if (typeof data.keyword !== 'string' || typeof data.parameterType !== "string") {
                this.logger.error('Invalid input types for linkedin_search_id task');
                return { result: null, error: "Invalid input types: keyword and parameterType must be strings", success: false };
            }
            task.input = { 
                keyword: data.keyword, 
                parameterType: data.parameterType, 
                limit: data.limit || 20,
                mediaAccountId: data.mediaAccountId,
                userId: data.userId
            };
            
            break;
        case "sn_people_search":
            if (!data.searchParams || typeof data.searchParams !== 'object') {
                this.logger.error('Invalid input for sn_people_search task - searchParams required');
                return { result: null, error: "Invalid input: searchParams must be an object", success: false };
            }
            task.input = {
                searchParams: data.searchParams,
                mediaAccountId: data.mediaAccountId,
                userId: data.userId
            };
            break;
        case "invite_test":
            if (typeof data.testMessage !== 'string') {
               task.input = {
                mediaAccountId: data.mediaAccountId,
                userId: data.userId
                }
            }
            break;
        case "connection_request":
            task.input = {
                mediaAccountId: data.mediaAccountId,
                userId: data.userId
            };
            break;
        case "preview_connection_request":
            if (!data.mediaAccountId || !data.userId || !data.searchType || !data.peopleSearchId) {
                this.logger.error('Invalid input for preview_connection_request task');
                return { result: null, error: 'Invalid input: mediaAccountId, userId, searchType, and peopleSearchId are required', success: false };
            }
            task.input = {
                mediaAccountId: data.mediaAccountId,
                userId: data.userId,
                searchType: data.searchType,
                peopleSearchId: data.peopleSearchId
            };
            break;
        case "c_post_search":
            if (!data.searchParams || typeof data.searchParams !== 'object') {
                this.logger.error('Invalid input for c_post_search task - searchParams required');
                return { result: null, error: "Invalid input: searchParams must be an object", success: false };
            }
            task.input = {
                searchParams: data.searchParams,
                mediaAccountId: data.mediaAccountId,
                userId: data.userId
            };
            break;
        case "c_people_search":
            if (!data.searchParams || typeof data.searchParams !== 'object') {
                this.logger.error('Invalid input for c_people_search task - searchParams required');
                return { result: null, error: "Invalid input: searchParams must be an object", success: false };
            }
            task.input = {
                searchParams: data.searchParams,
                mediaAccountId: data.mediaAccountId,
                userId: data.userId
            };
            break;
        case "c_company_search":
            if (!data.searchParams || typeof data.searchParams !== 'object') {
                this.logger.error('Invalid input for c_company_search task - searchParams required');
                return { result: null, error: "Invalid input: searchParams must be an object", success: false };
            }
            task.input = {
                searchParams: data.searchParams,
                mediaAccountId: data.mediaAccountId,
                userId: data.userId
            };
            break;
        case "post_engagement_task_update":
            task.input = {
                postEngagementSearchId: data.postEngagementSearchId,
                isUpdate: data.isUpdate || false,
                mediaAccountId: data.mediaAccountId,
                userId: data.userId
            };
            break;
        case "LIST_CAMPAIGN_COMMENT":
            if (!data.listCampaignId) {
                this.logger.error('Invalid input for LIST_CAMPAIGN_COMMENT task - listCampaignId required');
                return { result: null, error: 'Invalid input: listCampaignId is required', success: false };
            }
            task.input = {
                listCampaignId: data.listCampaignId,
                callNumber: Number(data.callNumber || data.calls || 1),
                mediaAccountId: data.mediaAccountId,
                userId: data.userId
            };
            break;
        default:
            this.logger.error(`Unknown task type: ${taskType}`);
            return { result: null, error: "Unknown task type", success: false };
    }

    this.tasks.set(taskId, task);
    
    // Send task to appropriate workers
    try {
        if (!data.mediaAccountId) {
            // Find workers in the specified workspace
            const workersInWS = Array.from(this.processes.values())
                .filter(workerProcess => workerProcess.workspaceId === workspaceId);

            if (workersInWS.length === 0) {
                this.logger.error(`No workers found for workspace: ${workspaceId}`);
                this.tasks.delete(taskId);
                return { result: null, error: "No workers available in workspace", success: false };
            }

            // Broadcast task to all workers in workspace
            for (const process of workersInWS) {
                process.worker.postMessage({ type: 'taskPosted', taskType, taskId });
            }
        } else {
            // Find worker with matching mediaAccountID
            const allWorkers = Array.from(this.processes.values());
            // Note: process stores as mediaAccountID (uppercase), data comes as mediaAccountId (lowercase)
            const workerProcess = allWorkers.find(process => 
                process.mediaAccountID === data.mediaAccountId || 
                process.mediaAccountID === data.mediaAccountID
            );
            
            if (!workerProcess) {
                this.logger.error(`Worker not found for mediaAccountId: ${data.mediaAccountId}`, {
                    searchingFor: data.mediaAccountId,
                    searchingForType: typeof data.mediaAccountId,
                    availableWorkers: allWorkers.map(w => ({ 
                        id: w.id, 
                        mediaAccountID: w.mediaAccountID,
                        mediaAccountIDType: typeof w.mediaAccountID,
                        workspaceId: w.workspaceId 
                    }))
                });
                this.tasks.delete(taskId);
                return { result: null, error: "Specified worker not found", success: false };
            }

            this.logger.info(`Routing task to specific worker`, {
                taskId,
                taskType,
                workerId: workerProcess.id,
                mediaAccountID: workerProcess.mediaAccountID,
                matchedBy: data.mediaAccountId
            });

            workerProcess.worker.postMessage({ type: 'taskPosted', taskType, taskId });
        }
        
        this.logger.info('Task posted to worker', {
            taskId: taskId,
            taskType: taskType,
            uuid: uuid,
            workspaceId: workspaceId
        });
        
        // Return success immediately - result will be emitted via WebSocket when worker completes
        return { success: true, taskId: taskId, message: 'Task posted to worker' };
        
    } catch (err) {
        this.logger.error(`Error posting task to worker(s):`, err);
        this.tasks.delete(taskId);
        return { result: null, error: "Failed to post task to worker", success: false };
    }
}

    getActiveWorkerCount(){
        return this.processes.size;
    }

    getStatusSummary(){
        const summary = {
            total: this.processes.size,
            byStatus: {},
            byWorkspace: {}
        };

        for (const process of this.processes.values()) {
            // Count by status
            if (!summary.byStatus[process.state?.status]) {
                summary.byStatus[process.state?.status] = 0;
            }
            summary.byStatus[process.state?.status]++;

            // Count by workspace
            if (process.workspaceId) {
                if (!summary.byWorkspace[process.workspaceId]) {
                    summary.byWorkspace[process.workspaceId] = 0;
                }
                summary.byWorkspace[process.workspaceId]++;
            }
        }

        return summary;
    }

    // Restart all workers (graceful shutdown then restart)
    async restartWorkers(options = {}) {
        this.logger.info('🔄 Starting worker restart process...');
        
        try {
            // Get count before shutdown
            const workerCount = this.processes.size;
            this.logger.info(`Shutting down ${workerCount} existing workers...`);
            
            // Shutdown all workers
            await this.shutdownAllWorkers();

            // Reset shutdown state for restart flow
            // shutdownAllWorkers() sets this flag to block new workers during teardown,
            // but restart needs to allow fresh workers immediately after cleanup.
            this.isShuttingDown = false;
            
            // Wait a moment for cleanup
            await new Promise(resolve => setTimeout(resolve, 2000));
            
            // Start fresh workers
            this.logger.info('Starting fresh workers...');
            await this.startWorkers(options);
            
            const newWorkerCount = this.processes.size;
            this.logger.info(`✅ Worker restart complete: ${newWorkerCount} workers restarted`);
            
            return { success: true, workersRestarted: newWorkerCount };
            
        } catch (error) {
            // Ensure manager is not left in shutdown-only mode after failed restart attempts
            this.isShuttingDown = false;
            this.logger.error('Failed to restart workers:', error);
            throw error;
        }
    }

    // NEW: Graceful shutdown of all workers
    async shutdownAllWorkers() {
        this.isShuttingDown = true;
        // Use console.log during shutdown to avoid writing to closed Winston streams
        console.log(`[${new Date().toISOString()}] Shutting down all workers (${this.processes.size} total)...`);
        
        const workerIds = Array.from(this.processes.keys());
        
        for (const id of workerIds) {
            const workerProcess = this.processes.get(id);
            if (workerProcess) {
                // Send shutdown message first (graceful)
                try {
                    workerProcess.worker.postMessage({ type: 'shutdown' });
                } catch (error) {
                    console.error(`[${new Date().toISOString()}] Error sending shutdown message to worker ${id}:`, error);
                }
            }
        }
        
        // Wait a bit for graceful shutdown
        await new Promise(resolve => setTimeout(resolve, 60000));
        
        // Force cleanup any remaining workers
        for (const id of workerIds) {
            const workerProcess = this.processes.get(id);
            if (workerProcess) {
                this._cleanupWorker(workerProcess);
                this.processes.delete(id);
            }
        }
        
        // Clean up all remaining tasks
        for (const [, task] of this.tasks.entries()) {
            if (task && task.promise) {
                try {
                    task.promise.reject(new Error('System shutdown'));
                } catch {
                    // Promise might already be resolved/rejected
                }
            }
        }
        this.tasks.clear();
        
        console.log(`[${new Date().toISOString()}] All workers shut down successfully`);
    }

    async getNotifications(accountId){
        const workerProcess = this.processes.get(accountId);
        if (!workerProcess) {
            this.logger.warn(`Worker process not found for accountId: ${accountId}`);
            return {id: '0', status: 'not_found', message: `Process with id: ${accountId} not found`}; // Fixed typo in 'message'
        }

        
    }

    /**
     * Generate test activity report for completed test run
     * @param {string} providerId - The test worker's provider ID (e.g., 'test-provider-1234567890')
     */
    async generateTestReport(providerId) {
        try {
            const { generateTestReport } = require('../scripts/generate-test-report');
            const fs = require('fs');
            const path = require('path');
            
            // Test worker logs are in testLogs directory
            const workerLogDir = path.resolve(__dirname, '../testLogs');
            
            if (!fs.existsSync(workerLogDir)) {
                this.logger.warn(`Test logs directory not found: ${workerLogDir}`);
                return;
            }
            
            // Output report to the testLogs directory
            const reportPath = path.join(workerLogDir, 'test-activity-report.txt');
            
            this.logger.info('Generating test activity report', {
                providerId,
                logDirectory: workerLogDir,
                reportPath
            });
            
            // Generate the report (pass directory, it will find all .log files, with logger)
            await generateTestReport(workerLogDir, reportPath, this.logger);
            
            this.logger.info('Test activity report generated successfully', {
                reportPath
            });
            
        } catch (error) {
            this.logger.error('Failed to generate test activity report', {
                error: error.message,
                stack: error.stack,
                providerId
            });
            // Don't throw - report generation failure shouldn't stop cleanup
        }
    }
}


module.exports = WorkerManager;