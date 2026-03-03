
async function performInitialSync() {
        try {
            // First sync API limits
            let synced = false;
            let retry = 0;
            while (!synced) {
                this.logger.info(`beginning api sync ${retry + 1}`);
                let results = await this.apiSync(retry);
                this.logger.info(`sync success: ${results.success}, retry: ${results.retry}`);
                if(results.success) {
                    synced = true;
                } else {
                    retry++;
                }
            }

            // Then sync notifications
            try {
                this.logger.info('Beginning notification sync');
                let notificationResults = await this.notificationSync(0);
                if (notificationResults.success) {
                    this.logger.info('Notification sync completed successfully');
                } else {
                    this.logger.warn('Notification sync completed with warnings', {
                        retry: notificationResults.retry
                    });
                }
            } catch (notifErr) {
                // Log but don't fail the entire sync if notifications fail
                this.logger.error('Notification sync failed, continuing with worker startup', {
                    error: notifErr.message,
                    stack: notifErr.stack
                });
            }
        } catch(e) {
            this.logger.error(`Api sync error for worker id: ${this.id}`, {
                error: e.message,
                stack: e.stack
            });
            throw e;
        }
}

module.exports = { performInitialSync }