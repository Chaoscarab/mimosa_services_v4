const { parentPort } = require('worker_threads');
const { commentOnPost } = require('../jobHandlers/commentOnPost');

/**
 * Comment On Post Executor
 * Posts a single LLM-generated comment on a LinkedIn post.
 */
async function execute(task, processor) {
    const taskId = task.id || `cc-comment-${Date.now()}`;

    try {
        processor.currentTask = task;

        processor.logger.info('Executing Content Coach comment on post', {
            taskId,
            postId: task.input?.post?.id
        });

        const result = await commentOnPost.call(processor, task.input);

        parentPort.postMessage({
            type: "taskComplete",
            taskType: task.type,
            taskId,
            data: result,
            notification: result.success
                ? `Comment posted on ${task.input?.post?.authorName || 'post'}`
                : `Comment failed: ${result.message}`
        });

    } catch (error) {
        processor.logger.error('Content Coach comment executor error', {
            taskId,
            error: error.message,
            stack: error.stack
        });

        parentPort.postMessage({
            type: "taskError",
            taskType: task.type,
            taskId,
            error: error.message
        });
        throw error;
    }
}

module.exports = { execute };
