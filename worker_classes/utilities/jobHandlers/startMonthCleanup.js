const { rawQuery } = require('../../../utilities/database/postgres/queries/CorePgCRUD');
const { monthStartApiReset } = require('../../../utilities/database/postgres/query_builders/queryBuilder');
const { testReport } = require('../../../utilities/reporting/testReport');

async function startMonthCleanup() {
    try {
        let results = await rawQuery(monthStartApiReset(this.mediaAccountId), this.logger);
        
        this.logger.info('Monthly API call counts reset successfully for mediaAccountId:', this.mediaAccountId);

        // Also reset monthly counts in SQLite so apiCleanup doesn't overwrite the PG reset
        try {
            const sqliteRecords = await this.sqlite.helpers.getApiLimitsByAccount(this.id);
            for (const record of sqliteRecords) {
                await this.sqlite.helpers.updateApiLimit(
                    record.id,
                    record.limit_day,
                    record.limit_week,
                    record.limit_month,
                    record.limit_set_day,
                    record.limit_set_week,
                    record.limit_set_month,
                    record.delay_min,
                    record.delay_max,
                    record.priority,
                    record.week_constraint,
                    record.day_constraint,
                    record.active,
                    record.calls_made_day,
                    record.calls_made_week,
                    0 // Reset calls_made_month
                );
            }
            this.logger.info('Monthly counts also reset in SQLite', { recordCount: sqliteRecords.length });
        } catch (sqliteErr) {
            this.logger.error('Failed to reset monthly counts in SQLite', { error: sqliteErr.message });
        }
        
        if (this.date) {
            testReport({ api: 'Monthly_Cleanup', day: new Date().getDay(), newMonth: new Date().getDate() === 1 ? true : false, message: `Monthly cleanup done` });
        }
        return { success: true, data: results };
    } catch (err) {
        this.logger.error('Error during start of month cleanup job:', err);
        throw err;
    }
}

module.exports = { startMonthCleanup }
