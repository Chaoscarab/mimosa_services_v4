const { rawQuery } = require('../../../utilities/database/postgres/queries/CorePgCRUD');
const { dayStartApiReset } = require('../../../utilities/database/postgres/query_builders/queryBuilder');
const { testReport } = require('../../../utilities/reporting/testReport');
async function startDayCleanup() {
    try{
        let results = await rawQuery(dayStartApiReset(this.mediaAccountId), this.logger);
        
        // For test workers, reset connection message completion status for new day
        // Only reset records where the form is NOT exhausted (still has pagination to do)
        if(this.testId){
            this.logger.info('Test worker: Resetting connection message completion status for forms that are not exhausted');
            const resetQuery = {
                text: `UPDATE "cpeoplesearch_connectionmessage" 
                       SET "isCompleted" = $1 
                       WHERE "mediaAccountId" = $2 
                       AND "isCompleted" = $3 
                       AND "peopleSearchId" IN (
                           SELECT id FROM "cpeoplesearch" 
                           WHERE "mediaAccountId" = $2 
                           AND ("formState" IS NULL OR "formState" != 'exhausted')
                       )`,
                values: [false, this.mediaAccountId, true]
            };
            const result = await rawQuery(resetQuery, this.logger);
            this.logger.info('Connection message completion status reset complete', {
                rowsReset: result.rowCount || 0
            });
        }
        
        this.logger.info('Daily API call counts reset successfully for mediaAccountId:', this.mediaAccountId);
        if(this.date){
                    testReport({ api: 'Daily_Cleanup', day: new Date().getDay(), newWeek: new Date().getDay() === 0? true : false, message: `Daily cleanup done` });
                    }
        return {success: true, data: results};
    }catch(err){
        this.logger.error('Error during start of day cleanup job:', err);
        throw err;
    }
}

module.exports = { startDayCleanup }
