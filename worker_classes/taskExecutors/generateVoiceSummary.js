const { parentPort } = require('worker_threads');
const { analyzeProfile } = require('../../beta_features/content_coach/llm/profileAnalyzer');

/**
 * Generate Voice Summary executor
 * Impromptu task: receives writing samples + professional info, sends them
 * to the profileAnalyzer LLM, returns both backgroundSummary and styleSummary
 * via parentPort for socket relay.
 */
async function execute(task, processor) {
    const taskId = task.id || `voicesummary-${Date.now()}`;

    try {
        processor.currentTask = task;
        const {
            textSample1, textSample2, textSample3,
            role, targetAudience, goals, achievements,
            articleSample, conversationSample
        } = task.input || {};

        if (!textSample1 || !textSample2 || !textSample3) {
            throw new Error('All three LinkedIn post samples are required');
        }

        if (!processor.anthropic) {
            throw new Error('Anthropic client not initialized');
        }

        processor.logger.info('Generating brand profile via profileAnalyzer', { taskId });

        const professionalInfo = { role, targetAudience, goals, achievements };
        const writingSamples = {
            linkedinPost1: textSample1,
            linkedinPost2: textSample2,
            linkedinPost3: textSample3,
            articleSample: articleSample || '',
            conversationSamples: conversationSample || ''
        };

        const result = await analyzeProfile(
            processor.anthropic,
            professionalInfo,
            writingSamples,
            processor.logger
        );

        if (result.success) {
            processor.logger.info('Brand profile generated successfully', { taskId });
            parentPort.postMessage({
                type: "taskComplete",
                taskType: task.type,
                notification: 'Brand profile generated successfully',
                taskId: taskId,
                data: {
                    status: 'success',
                    summary: result.styleSummary,
                    backgroundSummary: result.backgroundSummary
                }
            });
        } else {
            processor.logger.error('Brand profile generation failed', {
                taskId,
                error: result.error
            });
            parentPort.postMessage({
                type: "taskComplete",
                taskType: task.type,
                notification: 'Brand profile generation failed',
                taskId: taskId,
                data: {
                    status: 'error',
                    message: result.error || 'Failed to generate brand profile'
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
