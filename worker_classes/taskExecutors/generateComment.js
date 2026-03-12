const { parentPort } = require('worker_threads');
const { generateComment } = require('../utilities/llm/claudeClient');
const { readRecord } = require('../../utilities/database/postgres/queries/CorePgCRUD');

/**
 * Generate LinkedIn Comment executor
 * Scheduled task: reads voice context from DB, generates a comment
 * for a target post using the user's style.
 * 
 * NOTE: The actual posting via Unipile API is not yet implemented.
 * This executor generates the comment and sends it back for review/queueing.
 */


async function execute(task, processor) {
    const taskId = task.id || `gencomment-${Date.now()}`;

    try {
        processor.currentTask = task;

        if (!processor.anthropic) {
            throw new Error('Anthropic client not initialized');
        }

        // Read voice context from database
        const voiceContext = await readRecord(
            'voice_context',
            { mediaAccountId: processor.mediaAccountId },
            processor.logger
        );

        if (!voiceContext?.data || (Array.isArray(voiceContext.data) && voiceContext.data.length === 0)) {
            processor.logger.info('No voice context found for this account - skipping comment generation', {
                taskId,
                mediaAccountId: processor.mediaAccountId
            });
            parentPort.postMessage({
                type: "taskComplete",
                taskType: task.type,
                notification: 'No voice context configured - skipping',
                taskId: taskId
            });
            return;
        }

        const ctx = Array.isArray(voiceContext.data) ? voiceContext.data[0] : voiceContext.data;

        if (!ctx.styleSummary) {
            processor.logger.info('Voice context has no style summary - skipping comment generation', {
                taskId
            });
            parentPort.postMessage({
                type: "taskComplete",
                taskType: task.type,
                notification: 'Voice context missing style summary - skipping',
                taskId: taskId
            });
            return;
        }

        // TODO: Retrieve target post content via Unipile API
        // For now, this task will be ready to plug in once Unipile feed retrieval is implemented.
        // The flow will be:
        // 1. Fetch recent posts from LinkedIn feed via Unipile
        // 2. Select a post to comment on
        // 3. Optionally retrieve chat history via Unipile for additional voice context
        // 4. Generate comment using Claude
        // 5. Post comment via Unipile API

        const postContent = task.input?.postContent;
        const chatHistory = task.input?.chatHistory || [];

        if (!postContent) {
            processor.logger.info('No target post content provided - skipping comment generation', {
                taskId
            });
            parentPort.postMessage({
                type: "taskComplete",
                taskType: task.type,
                notification: 'No target post for comment generation',
                taskId: taskId
            });
            return;
        }

        processor.logger.info('Generating LinkedIn comment', { taskId });

        const result = await generateComment(
            processor.anthropic,
            postContent,
            ctx.styleSummary,
            chatHistory,
            processor.logger
        );

        if (result.success) {
            processor.logger.info('LinkedIn comment generated successfully', {
                taskId,
                commentLength: result.comment?.length
            });

            // TODO: Post comment via Unipile API once available
            // For now, send back as a completed task with the generated comment

            parentPort.postMessage({
                type: "taskComplete",
                taskType: task.type,
                notification: 'LinkedIn comment generated successfully',
                taskId: taskId,
                data: {
                    status: 'success',
                    comment: result.comment,
                    postContent: postContent
                }
            });
        } else {
            processor.logger.error('LinkedIn comment generation failed', {
                taskId,
                error: result.error
            });
            parentPort.postMessage({
                type: "taskComplete",
                taskType: task.type,
                notification: 'LinkedIn comment generation failed',
                taskId: taskId,
                data: {
                    status: 'error',
                    message: result.error
                }
            });
        }
    } catch (e) {
        processor.logger.error('Error performing GENERATE_COMMENT task', e);
        throw e;
    }
}

module.exports = { execute };
