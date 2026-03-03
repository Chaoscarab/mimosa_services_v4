# Worker Classes - Architecture & Development Guide

## Overview

The worker system is modularized for scalability and maintainability. Each component has a single responsibility, making it easy to add new functionality without touching existing code.

## Architecture

```
worker_classes/
├── worker.js                      # Core ClientWorker class
├── WorkerInitializer.js           # Method bindings and initialization
├── WorkerMessageHandlers.js       # ParentPort message handling
├── taskExecutors/
│   ├── index.js                   # Task registry and dispatcher
│   └── [taskName].js              # Individual task executors
└── utilities/                     # Shared utilities and methods
```

## Adding a New Task Type

### 1. Create Task Executor

Create a new file in `taskExecutors/` (e.g., `myNewTask.js`):

```javascript
const { parentPort } = require('worker_threads');

/**
 * My New Task executor - description of what it does
 */
async function execute(task, processor) {
    try {
        processor.logger.info('Executing my new task', {
            taskId: task.id,
            // Log relevant task details
        });
        
        // Set current task if needed
        processor.currentTask = task;
        
        // Execute your task logic
        const result = await processor.myTaskMethod(task.input);
        
        // Send success response
        parentPort.postMessage({
            type: "taskComplete",
            taskId: task.id,
            data: result
        });
        
        processor.logger.info('Task completed successfully', {
            taskId: task.id
        });
        
    } catch (e) {
        processor.logger.error('Error performing my_new_task', {
            taskId: task.id,
            error: e.message,
            stack: e.stack
        });
        
        // Send error response
        parentPort.postMessage({
            type: "taskError",
            taskId: task.id,
            error: e.message
        });
        
        throw e;
    } finally {
        processor.currentTask = null;
    }
}

module.exports = { execute };
```

### 2. Register in Task Registry

Add your task to `taskExecutors/index.js`:

```javascript
const myNewTask = require('./myNewTask');

const taskExecutors = {
    'my_new_task': myNewTask,
    // ... existing tasks
};
```

### 3. Add Task Handler Method (if needed)

If your task requires a new method, add it to the appropriate utility file and bind it in `WorkerInitializer.js`:

```javascript
// In bindJobHandlers()
function bindJobHandlers(worker) {
    worker.myTaskMethod = myTaskMethod.bind(worker);
    // ... existing bindings
}
```

### 4. Add Socket Listener (for impromptu tasks)

If your task can be triggered via WebSocket, add a handler in `socket/ioServer.js`:

```javascript
socket.on('my_new_task', async (data) => {
    // Validate and forward to WorkerManager
    const result = await manager.addTask(uuid, 'my_new_task', workspaceId, {
        userId,
        taskData: data
    });
});
```

### 5. Add WorkerManager Support

Add a case in `worker_classes/workerManager.js`:

**In `addTask()` method:**
```javascript
switch (taskType) {
    case "my_new_task":
        task.input = {
            taskData: data.taskData,
            mediaAccountId: data.mediaAccountId,
            userId: data.userId
        };
        break;
    // ... other cases
}
```

**In `taskComplete` handler:**
```javascript
switch (task.task) {
    case 'my_new_task': {
        this.io.to(`user_${task.user}`).emit('my_new_task_response', {
            uuid: task.uuid,
            status: 'results',
            data: message.data
        });
    }
    break;
    // ... other cases
}
```

**In `taskError` handler:**
```javascript
switch (task.task) {
    case 'my_new_task': {
        this.io.to(`user_${task.user}`).emit('my_new_task_response', {
            uuid: task.uuid,
            status: 'error',
            message: message.error || 'Task execution failed'
        });
        break;
    }
    // ... other cases
}
```

### 6. Add Message Handler (for impromptu tasks with API limits)

If your task needs API limit checking before queuing, add a handler in `WorkerMessageHandlers.js`:

```javascript
async function queueMyNewTask(task, processor) {
    processor.logger.info('Received my new task - adding to queue', { 
        taskId: task.id 
    });
    
    // Check API limits if needed
    const apiLabel = 'MY_API_LABEL';
    const apiLimit = await processor.getApiMethod(apiLabel);
    
    if (!apiLimit) {
        throw new Error(`No API limit found for ${apiLabel}`);
    }
    
    if (apiLimit.calls_made_day >= apiLimit.limit_day) {
        parentPort.postMessage({
            type: "taskRejected",
            taskId: task.id,
            reason: "Daily API limit reached"
        });
        return;
    }
    
    // Add to impromptu queue
    const impromptuTask = {
        type: 'my_new_task',
        id: task.id,
        input: task.input
    };
    
    processor.impromptuTasks.push(impromptuTask);
    interruptCurrentTask(processor);
    processor.triggerTaskProcessing();
}

// Add case in handleGetTask()
switch (task.task) {
    case 'my_new_task':
        await queueMyNewTask(task, processor);
        break;
    // ... other cases
}
```

## Task Types

### Scheduled Tasks
- Queued in `processor.scheduledTasks`
- Processed in order during normal operation
- Examples: `LINKEDIN_INVITE_CLASSIC`, `invite_sync`, `start_day_cleanup`

### Impromptu Tasks
- Queued in `processor.impromptuTasks` (highest priority)
- Triggered by external events (WebSocket messages)
- Can interrupt current task execution
- Examples: `linkedin_search_id`, `sn_people_search`, `invite_test`

## Task Execution Flow

```
Client Request (WebSocket)
    ↓
socket/ioServer.js - Validates & sends to WorkerManager
    ↓
WorkerManager.addTask() - Creates task object
    ↓
Worker receives 'taskPosted' message
    ↓
WorkerMessageHandlers.js - Checks API limits, queues task
    ↓
taskExecutors/index.js - Dispatches to specific executor
    ↓
taskExecutors/[taskName].js - Executes task logic
    ↓
WorkerManager receives 'taskComplete'
    ↓
Emits response to client via WebSocket
```

## Best Practices

1. **Keep executors focused**: Each executor should do one thing well
2. **Log appropriately**: Use structured logging with relevant context
3. **Handle errors gracefully**: Always catch and report errors with details
4. **Clean up resources**: Use `finally` blocks to reset `currentTask`
5. **Respect API limits**: Check limits before queuing impromptu tasks
6. **Use parentPort for communication**: Never throw unhandled exceptions
7. **Document your code**: Add JSDoc comments explaining task purpose

## Common Patterns

### Simple Task (no API limits)
```javascript
async function execute(task, processor) {
    processor.currentTask = task;
    const result = await processor.someMethod(task.input);
    processor.currentTask = null;
}
```

### Task with API Response
```javascript
async function execute(task, processor) {
    try {
        const result = await processor.apiMethod(task.input);
        parentPort.postMessage({
            type: "taskComplete",
            taskId: task.id,
            data: result
        });
    } catch (e) {
        parentPort.postMessage({
            type: "taskError",
            taskId: task.id,
            error: e.message
        });
    }
}
```

### Interruptible Task
```javascript
async function execute(task, processor) {
    processor.currentTask = task;
    const result = await processor.methodWithInterruptCheck();
    
    if (result.interrupted) {
        processor.scheduledTasks.unshift(task); // Re-queue
        return;
    }
    
    // Continue with success handling
}
```

## Debugging

1. **Check logs**: Worker logs are in `logs/worker-{providerId}/`
2. **Test tasks use**: `testLogs/` directory
3. **Enable debug logging**: Set log level to 'debug' in config
4. **Use structured logging**: Always include taskId, userId, workspaceId

## Testing

Test your task executor independently:

```javascript
const myNewTask = require('./taskExecutors/myNewTask');

const mockProcessor = {
    logger: console,
    currentTask: null,
    myTaskMethod: async (input) => ({ success: true })
};

const mockTask = {
    id: 'test-123',
    type: 'my_new_task',
    input: { /* test data */ }
};

await myNewTask.execute(mockTask, mockProcessor);
```

## Further Reading

- [Worker Thread Documentation](https://nodejs.org/api/worker_threads.html)
- [API Limits Implementation](../MONTHLY_API_LIMITS_IMPLEMENTATION.md)
- [WebSocket API Reference](../WEBSOCKET_API_REFERENCE.md)
