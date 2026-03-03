const { updateRecord } = require('../../../../utilities/database/postgres/queries/CorePgCRUD')

function apiCleanupMethod() {
    return async function() {  
    this.logger.info('Beginning api cleanup')
    try {
        this.logger.info('retrieving sqlite api records');
        const existingRecords = await this.sqlite.helpers.getApiLimitsByAccount(this.id);
        this.logger.info(`Found ${existingRecords.length} records to process`);

        // Process records sequentially with existing retry logic
        for (const record of existingRecords) {
            try {
                // updateRecord already handles transactions
                const result = await updateRecord(
                    'ApiLimitsAndUsage',
                    record.pg_id, 
                    { 
                        calls_made_day: record.calls_made_day,
                        calls_made_week: record.calls_made_week,
                        calls_made_month: record.calls_made_month
                    }, 
                    this.logger
                );

                if (result) {
                    // deleteApiLimit uses the built-in retry logic from createWALConnection
                    await this.sqlite.helpers.deleteApiLimit(record.id);
                }
            } catch (err) {
                this.logger.error(`Failed to process record ${record.id}`, err);
                throw err;
            }
        }
    } catch (e) {
        this.logger.error(`api cleanup error on process: ${this.id}`, e);
        throw e;
    }
}
}

module.exports = { apiCleanupMethod }