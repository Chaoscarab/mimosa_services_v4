const { rawQuery } = require('../../../utilities/database/postgres/queries/CorePgCRUD');
const { monthStartApiReset } = require('../../../utilities/database/postgres/query_builders/queryBuilder');
const { testReport } = require('../../../utilities/reporting/testReport');

async function startMonthCleanup() {
    try {
        let results = await rawQuery(monthStartApiReset(this.mediaAccountId), this.logger);
        
        this.logger.info('Monthly API call counts reset successfully for mediaAccountId:', this.mediaAccountId);
        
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
