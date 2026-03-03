const { updateRecord } = require('../../../../utilities/database/postgres/queries/CorePgCRUD');

function notificationCleanupMethod() {
    return async function() {  
        this.logger.info('Beginning notification cleanup');
        
        try {
            this.logger.info('Retrieving sqlite notification records');
            const existingRecords = await this.sqlite.helpers.getNotificationsByWorkerId(this.id);
            this.logger.info(`Found ${existingRecords.length} notification records to cleanup`);

            if (existingRecords.length === 0) {
                this.logger.info('No notifications to cleanup');
                return;
            }

            // Delete all notifications for this worker in a single operation
            // The sync method should have already created/updated these in PostgreSQL
            // We're just cleaning up the SQLite copies now
            await this.sqlite.helpers.deleteNotificationsByWorkerId(this.id);

            this.logger.info('Notification cleanup completed successfully', {
                deletedCount: existingRecords.length
            });
        } catch (e) {
            this.logger.error(`Notification cleanup error on process: ${this.id}`, e);
            throw e;
        }
    }
}

module.exports = { notificationCleanupMethod };
