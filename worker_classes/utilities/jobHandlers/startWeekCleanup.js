const { rawQuery} = require('../../../utilities/database/postgres/queries/CorePgCRUD');
const { weekStartAPiReset } = require('../../../utilities/database/postgres/query_builders/queryBuilder');
const { testReport } = require('../../../utilities/reporting/testReport');
async function startWeekCleanup() {
    try{
        
        let results = await rawQuery(weekStartAPiReset(this.mediaAccountId), this.logger);
        
        this.logger.info('Weekly API call counts reset successfully for mediaAccountId:', this.mediaAccountId);

        // Also reset weekly counts in SQLite so apiCleanup doesn't overwrite the PG reset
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
                    0, // Reset calls_made_week
                    record.calls_made_month
                );
            }
            this.logger.info('Weekly counts also reset in SQLite', { recordCount: sqliteRecords.length });
        } catch (sqliteErr) {
            this.logger.error('Failed to reset weekly counts in SQLite', { error: sqliteErr.message });
        }
        
        if(this.date){
                    testReport({ api: 'Weekly_Cleanup', day: new Date().getDay(), newWeek: new Date().getDay() === 0? true : false, message: `Weekly cleanup done` });
                    }
        return {success: true, data: results};
    }catch(err){
        this.logger.error('Error during start of week cleanup job:', err);
        throw err;
    }
}

module.exports = { startWeekCleanup }