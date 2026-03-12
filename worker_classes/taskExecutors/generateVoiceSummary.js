const { parentPort } = require('worker_threads');
const { generateStyleSummary } = require('../utilities/llm/claudeClient');

/**
 * Generate Voice Summary executor
 * Impromptu task: receives 3 text samples, sends them to Claude,
 * returns the style summary via parentPort for socket relay.
 */
async function execute(task, processor) {
    const taskId = task.id || `voicesummary-${Date.now()}`;

    try {
        processor.currentTask = task;
        const { textSample1, textSample2, textSample3 } = task.input || {};

        if (!textSample1 || !textSample2 || !textSample3) {
            throw new Error('All three text samples are required');
        }

        if (!processor.anthropic) {
            throw new Error('Anthropic client not initialized');
        }

        processor.logger.info('Generating voice style summary', { taskId });

        const result = await generateStyleSummary(
            processor.anthropic,
            textSample1,
            textSample2,
            textSample3,
            processor.logger
        );

        if (result.success) {
            processor.logger.info('Voice style summary generated successfully', { taskId });
            parentPort.postMessage({
                type: "taskComplete",
                taskType: task.type,
                notification: 'Voice style summary generated successfully',
                taskId: taskId,
                data: {
                    status: 'success',
                    summary: result.summary
                }
            });
        } else {
            processor.logger.error('Voice style summary generation failed', {
                taskId,
                error: result.error
            });
            parentPort.postMessage({
                type: "taskComplete",
                taskType: task.type,
                notification: 'Voice style summary generation failed',
                taskId: taskId,
                data: {
                    status: 'error',
                    message: result.error || 'Failed to generate style summary'
                }
            });
        }
    } catch (e) {
        processor.logger.error('Error performing generate_voice_summary task', e);
        parentPort.postMessage({
            type: "taskError",
            taskId: taskId,
            error: e.message,
            data: {
                status: 'error',
                message: e.message
            }
        });
    }
}

module.exports = { execute };
