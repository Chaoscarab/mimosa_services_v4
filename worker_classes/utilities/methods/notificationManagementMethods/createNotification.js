/**
 * Create a notification for a worker in SQLite
 * Automatically manages the 100 most recent notifications per type in SQLite
 * Notifications will be synced to PostgreSQL on worker shutdown
 * 
 * @param {string} workerId - The worker/providerId
 * @param {string} type - Type of notification ('Log' or 'Error')
 * @param {string} message - The notification message
 * @param {Object} sqlite - SQLite connection with helpers
 * @param {Object} logger - Logger instance
 * @returns {Promise<Object>} - Result of the operation
 */
async function createNotification(workerId, type, message, sqlite, logger) {
    try {
        if (!workerId || !type || !message) {
            throw new Error('workerId, type, and message are required');
        }

        // Validate type
        if (!['Log', 'Error'].includes(type)) {
            throw new Error('type must be either "Log" or "Error"');
        }

        if (!sqlite || !sqlite.helpers) {
            throw new Error('SQLite connection not available');
        }

        logger.info(`Creating ${type} notification in SQLite for worker ${workerId}`, {
            messagePreview: message.substring(0, 50)
        });

        // Insert into SQLite - the helper automatically manages the 100 notification limit
        // by updating the oldest notification if >= 100 exist
        await sqlite.helpers.insertNotification(workerId, type, message);

        return { success: true };

    } catch (error) {
        logger.error('Failed to create notification in SQLite', {
            error: error.message,
            workerId,
            type,
            stack: error.stack
        });
        throw error;
    }
}

/**
 * Create a Log notification for a worker in SQLite
 */
async function createLogNotification(workerId, message, sqlite, logger) {
    return createNotification(workerId, 'Log', message, sqlite, logger);
}

/**
 * Create an Error notification for a worker in SQLite
 */
async function createErrorNotification(workerId, message, sqlite, logger) {
    return createNotification(workerId, 'Error', message, sqlite, logger);
}

module.exports = {
    createNotification,
    createLogNotification,
    createErrorNotification
};
