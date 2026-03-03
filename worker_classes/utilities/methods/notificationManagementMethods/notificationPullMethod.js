const { readRecord } = require('../../../../utilities/database/postgres/queries/CorePgCRUD');

function notificationPullMethod() {
    return async function (retry = 0) {
        this.logger.info('Beginning notification pull from PostgreSQL to SQLite', { workerId: this.id });
        
        try {
            // Verify SQLite connection
            if (!this.sqlite || !this.sqlite.helpers) {
                this.logger.error('SQLite connection not available for notification pull');
                throw new Error('SQLite connection not available');
            }

            // Check if MediaAccount exists in PostgreSQL
            this.logger.info('Checking if MediaAccount exists in postgres by providerId');
            let mediaAccount = await readRecord("MediaAccount", { providerId: this.id }, this.logger);
            
            if (!mediaAccount || !mediaAccount.data || mediaAccount.data.length === 0) {
                this.logger.warn('MediaAccount does not exist in PostgreSQL - skipping notification pull', {
                    providerId: this.id
                });
                return { success: false, retry: retry };
            }

            const workerId = this.id;

            // Get all notifications from PostgreSQL for this worker
            let pgNotifications = await readRecord("notifications", { worker_id: workerId }, this.logger);
            
            if (!pgNotifications || !pgNotifications.data || pgNotifications.data.length === 0) {
                this.logger.info('No PostgreSQL notifications to pull');
                return { success: true, retry };
            }

            this.logger.info(`Found ${pgNotifications.data.length} PostgreSQL notifications to pull`);

            // Process each notification type separately
            const notificationTypes = ['Log', 'Error'];
            let totalInserted = 0;
            let totalUpdated = 0;
            
            for (const type of notificationTypes) {
                const pgNotificationsOfType = pgNotifications.data.filter(n => n.type === type);
                
                if (pgNotificationsOfType.length === 0) {
                    this.logger.info(`No ${type} notifications to pull`);
                    continue;
                }

                this.logger.info(`Pulling ${pgNotificationsOfType.length} ${type} notifications to SQLite`);

                // Get existing SQLite notifications for comparison
                const existingSqliteNotifications = await this.sqlite.helpers.getNotificationsByWorkerId(workerId);
                const existingSqliteIds = new Set(
                    existingSqliteNotifications
                        .filter(n => n.type === type)
                        .map(n => n.id)
                );

                for (const pgNotification of pgNotificationsOfType) {
                    try {
                        if (existingSqliteIds.has(pgNotification.id)) {
                            // Update existing notification in SQLite
                            await this.sqlite.helpers.updateNotification(
                                pgNotification.id,
                                workerId,
                                pgNotification.message,
                                type
                            );
                            totalUpdated++;
                        } else {
                            // Insert new notification into SQLite
                            await this.sqlite.helpers.insertNotification(
                                workerId,
                                type,
                                pgNotification.message,
                                pgNotification.id
                            );
                            totalInserted++;
                        }
                    } catch (err) {
                        this.logger.error(`Failed to insert/update ${type} notification in SQLite`, {
                            error: err.message,
                            notificationId: pgNotification.id
                        });
                        // Continue with other notifications even if one fails
                    }
                }
            }

            this.logger.info('Notification pull completed successfully', {
                inserted: totalInserted,
                updated: totalUpdated
            });
            return { success: true, retry, inserted: totalInserted, updated: totalUpdated };

        } catch (err) {
            this.logger.error('Notification pull method failed', {
                error: err.message,
                stack: err.stack,
                workerId: this.id
            });
            
            // Retry logic
            if (retry < 3) {
                this.logger.info(`Retrying notification pull (attempt ${retry + 1}/3)`);
                return this.notificationPull(retry + 1);
            }
            
            throw err;
        }
    };
}

module.exports = { notificationPullMethod };
