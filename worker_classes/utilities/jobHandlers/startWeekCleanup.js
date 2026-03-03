const { rawQuery} = require('../../../utilities/database/postgres/queries/CorePgCRUD');
const { weekStartAPiReset } = require('../../../utilities/database/postgres/query_builders/queryBuilder');
const { testReport } = require('../../../utilities/reporting/testReport');
async function startWeekCleanup() {
    try{
        
        let results = await rawQuery(weekStartAPiReset(this.mediaAccountId), this.logger);
        
        this.logger.info('Weekly API call counts reset successfully for mediaAccountId:', this.mediaAccountId);
        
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