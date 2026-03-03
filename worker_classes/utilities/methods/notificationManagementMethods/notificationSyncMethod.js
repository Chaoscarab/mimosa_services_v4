const { readRecord } = require('../../../../utilities/database/postgres/queries/CorePgCRUD');
const { pool } = require('../../../../utilities/database/postgres/pool');

function notificationSyncMethod() {
    return async function (retry = 0) {
        this.logger.info('Beginning notification sync (shutdown)', { workerId: this.id });
        
        try {
            // Verify SQLite connection
            if (!this.sqlite || !this.sqlite.helpers) {
                this.logger.error('SQLite connection not available for notification sync');
                throw new Error('SQLite connection not available');
            }

            // Check if MediaAccount exists in PostgreSQL
            this.logger.info('Checking if MediaAccount exists in postgres by providerId');
            let mediaAccount = await readRecord("MediaAccount", { providerId: this.id }, this.logger);
            
            if (!mediaAccount || !mediaAccount.data || mediaAccount.data.length === 0) {
                this.logger.warn('MediaAccount does not exist in PostgreSQL - skipping notification sync', {
                    providerId: this.id
                });
                return { success: false, retry: retry };
            }

            const workerId = this.id;

            // Get SQLite notifications for this worker
            let sqliteNotifications = await this.sqlite.helpers.getNotificationsByWorkerId(workerId);
            if (!sqliteNotifications || sqliteNotifications.length === 0) {
                this.logger.info('No SQLite notifications to sync');
                return { success: true, retry };
            }

            this.logger.info(`Found ${sqliteNotifications.length} SQLite notifications to sync`);

            // Process each notification type separately
            const notificationTypes = ['Log', 'Error'];
            
            for (const type of notificationTypes) {
                const sqliteNotificationsOfType = sqliteNotifications.filter(n => n.type === type);
                
                if (sqliteNotificationsOfType.length === 0) {
                    this.logger.info(`No ${type} notifications to sync`);
                    continue;
                }

                this.logger.info(`Syncing ${sqliteNotificationsOfType.length} ${type} notifications to PostgreSQL`);

                // Build bulk upsert query - insert new or update existing if SQLite is newer
                const values = sqliteNotificationsOfType.map((n, idx) => {
                    const baseIdx = idx * 4;
                    return `($${baseIdx + 1}, $${baseIdx + 2}, $${baseIdx + 3}, $${baseIdx + 4})`;
                }).join(', ');

                const params = sqliteNotificationsOfType.flatMap(n => [
                    n.id || require('crypto').randomUUID(),
                    workerId,
                    type,
                    n.message
                ]);

                const upsertQuery = `
                    INSERT INTO "notifications" (id, "worker_id", type, message)
                    VALUES ${values}
                    ON CONFLICT (id) 
                    DO UPDATE SET
                        message = EXCLUDED.message,
                        "updated_at" = CURRENT_TIMESTAMP
                    WHERE "notifications"."updated_at" < CURRENT_TIMESTAMP
                `;

                try {
                    const result = await pool.query(upsertQuery, params);
                    this.logger.info(`Bulk upserted ${type} notifications`, {
                        rowCount: result.rowCount
                    });
                } catch (err) {
                    this.logger.error(`Failed to bulk upsert ${type} notifications`, {
                        error: err.message,
                        stack: err.stack
                    });
                    throw err;
                }

                // Now clean up excess notifications in PostgreSQL (keep only 100 most recent per type)
                const deleteExcessQuery = `
                    DELETE FROM "notifications"
                    WHERE id IN (
                        SELECT id FROM "notifications"
                        WHERE "worker_id" = $1 AND type = $2
                        ORDER BY "updated_at" DESC
                        OFFSET 100
                    )
                `;

                try {
                    const deleteResult = await pool.query(deleteExcessQuery, [workerId, type]);
                    if (deleteResult.rowCount > 0) {
                        this.logger.info(`Cleaned up ${deleteResult.rowCount} excess ${type} notifications from PostgreSQL`);
                    }
                } catch (err) {
                    this.logger.error(`Failed to clean up excess ${type} notifications`, {
                        error: err.message,
                        stack: err.stack
                    });
                    // Don't throw here - sync was successful even if cleanup failed
                }
            }

            this.logger.info('Notification sync completed successfully');
            return { success: true, retry };

        } catch (err) {
            this.logger.error('Notification sync method failed', {
                error: err.message,
                stack: err.stack,
                workerId: this.id
            });
            
            // Retry logic
            if (retry < 3) {
                this.logger.info(`Retrying notification sync (attempt ${retry + 1}/3)`);
                return this.notificationSync(retry + 1);
            }
            
            throw err;
        }
    };
}

module.exports = { notificationSyncMethod };
