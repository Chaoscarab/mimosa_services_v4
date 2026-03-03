const { createRecord, readRecord, updateRecord } = require('../../../../utilities/database/postgres/queries/CorePgCRUD')
const { getUnipileAccount } = require('../../fetch_requests/getUnipileAccount');
const config = require('@config');

function apiSyncMethod() {
    return async function (retry = 0) {
        this.logger.info('Beginning api sync')
        try {
            this.logger.info('retrieving api sqlite records')
            
            let unipileAccount = await getUnipileAccount(this.id, this.logger)

            if(unipileAccount.error || !unipileAccount.response){
                // Handle 401 Unauthorized errors gracefully (disconnected account)
                if(unipileAccount.error && unipileAccount.error.status === 401){
                    this.logger.warn('Account is disconnected or unauthorized - worker will pause', {
                        accountId: this.id,
                        error: unipileAccount.error
                    });
                    // Pause the worker instead of crashing
                    this.pause();
                    return { success: false, retry: retry }; // Return proper object for caller
                }
                
                this.logger.error('failed to retrieve unipile account', {
                    error: unipileAccount.error,
                    accountId: this.id
                });
                throw new Error('failed to retrieve unipile account')
            }

            // Check if MediaAccount exists in PostgreSQL first
            // Note: this.id is the providerId (Unipile account ID), not the MediaAccount.id (CUID)
            this.logger.info('checking if MediaAccount exists in postgres by providerId')
            let mediaAccount = await readRecord("MediaAccount", {providerId: this.id}, this.logger)
            
            if(!mediaAccount || !mediaAccount.data || mediaAccount.data.length === 0){
                this.logger.warn('MediaAccount does not exist in PostgreSQL - skipping API sync', {
                    providerId: this.id,
                    message: 'This account needs to be properly registered through the onboarding flow'
                });
                return { success: false, retry: retry }; // Return proper object for caller
            }

            // Get the actual MediaAccount ID (CUID) for foreign key relationships
            const mediaAccountId = mediaAccount.data[0].id;
            
            // Filter out items where updatedAt is from yesterday or earlier
            const startOfToday = new Date();
            startOfToday.setHours(0, 0, 0, 0);
            
            const updatedRecords = mediaAccount.data.filter((item) => {
                return new Date(item.updatedAt) >= startOfToday;
            });
            
            let retry = 0;
            if (updatedRecords.length > 0 && this.isDailyRestart === true) {
                while(updatedRecords.length > 0 && retry < 3){
                    retry++;
                    this.logger.warn('Daily Reset hasnt happened on scheduled daily restart - initializing daily api call reset', {
                        providerId: this.id
                    });
                    await this.startDayCleanup();

                    const recheckAccount = await readRecord("MediaAccount", {providerId: this.id}, this.logger)
                    updatedRecords.length = recheckAccount.data.filter((item) => {
                        return new Date(item.updatedAt) >= startOfToday;
                    }).length;
                }

                if(retry === 3 && updatedRecords.length > 0){
                    this.logger.error('Daily Reset failed after 3 attempts on scheduled daily restart - aborting API sync', {
                        providerId: this.id,
                    });
                    throw new Error('Daily Reset failed after 3 attempts - aborting API sync')
                }
            } else if (updatedRecords.length > 0) {
                this.logger.info('Detected same-day API usage timestamp; skipping startDayCleanup because this is not a scheduled daily restart', {
                    providerId: this.id,
                    updatedRecordsCount: updatedRecords.length
                });
            }
            this.logger.info('Found MediaAccount', { providerId: this.id, mediaAccountId });

            this.logger.info('retreiving postgres records')
            
            let pgApiRecords = await readRecord("ApiLimitsAndUsage", {mediaAccountId: mediaAccountId}, this.logger)

            let presentAPIS = pgApiRecords.data.map((item) => {
                return item.apiLabel})

            //check for missing postgres api records and make an entry where an api is missing in both sqlite and pg
            let missingAPIS = config.APIs.filter(obj => !presentAPIS.includes(obj.label));

            
            if(missingAPIS.length > 0){
                this.logger.info(`missing ${missingAPIS.length} postgres records, creating table entries for: ${missingAPIS.toString()}`)
                for (const record of missingAPIS) {
                        try{
                            let options = {
                                apiLabel: record.label, 
                                mediaAccountId: mediaAccountId, 
                                calls_made_day: 0, 
                                calls_made_week: 0,
                                calls_made_month: 0,
                                limit_day: record.limit_day, 
                                limit_week: record.limit_week,
                                limit_month: record.limit_month || 0,
                                limit_set_day: null,
                                limit_set_week: null,
                                limit_set_month: null,
                                delay_min: record.delay_min,
                                delay_max: record.delay_max,
                                priority: null,
                                week_constraint: false,
                                day_constraint: false,
                                //mock server does not return premium fetures so default to active, change in production to false
                                active: record.premium === "no"? true : unipileAccount.response.connection_params?.im?.premiumFeatures?.includes(record.label) ?? true
                            }
                            await createRecord("ApiLimitsAndUsage", options, this.logger)
                            this.logger.info(`api record creation successful for ${record.label}`)
                        }catch(err){
                            this.logger.error(`failed to create api entry for ${record.label}`, err)
                            throw err
                        }
                        
                }
                
                // Re-fetch PostgreSQL records after creating missing ones
                this.logger.info('Re-fetching PostgreSQL records after creating missing entries');
                pgApiRecords = await readRecord("ApiLimitsAndUsage", {mediaAccountId: mediaAccountId}, this.logger);
            }
            

            const yesterday = new Date()
            yesterday.setDate(yesterday.getDate() - 1)
            yesterday.setHours(23, 59, 59, 999)

            this.logger.info('syncing records')
            let cleanup = false

            // Get SQLite records AFTER potentially creating missing PostgreSQL records
            let existingRecords = await this.sqlite.helpers.getApiLimitsByAccount(this.id);
            this.logger.info(`Found ${existingRecords.length} existing SQLite records for account ${this.id}`);

            // Replace forEach with for...of for proper async handling
            for (const record of pgApiRecords.data) {
                
                try {
                    this.logger.info(`syncing ${record.apiLabel}`)
                    let matchingLiteRecord = existingRecords.find(liteRecord => liteRecord.api_label === record.apiLabel);

                    if (!matchingLiteRecord) {
                        this.logger.info(`no existing record for ${record.apiLabel} in sqlite db`)
                        await this.sqlite.helpers.insertApiLimit(
                            this.id, 
                            record.apiLabel, 
                            record.limit_day, 
                            record.limit_week,
                            record.limit_month || 0,
                            record.limit_set_day,
                            record.limit_set_week,
                            record.limit_set_month,
                            record.delay_min,
                            record.delay_max,
                            record.priority,
                            record.week_constraint ? 1 : 0,
                            record.day_constraint ? 1 : 0,
                            record.active ? 1 : 0,
                            record.calls_made_day,
                            record.calls_made_week,
                            record.calls_made_month || 0,
                            record.id
                        )
                        continue
                    }

                    const pgDate = new Date(record.updatedAt)
                    const liteDate = new Date(matchingLiteRecord.updated_at)

                    const apiFromYesterday = liteDate >= yesterday && liteDate < new Date()
                    if (apiFromYesterday) {
                        this.logger.info(`record older than ${yesterday} found. scheduling cleanup`)
                        cleanup = true
                    }

                    if (pgDate > liteDate) {
                        await this.sqlite.helpers.updateApiLimit(
                            matchingLiteRecord.id,
                            record.limit_day,
                            record.limit_week,
                            record.limit_month,
                            record.limit_set_day,
                            record.limit_set_week,
                            record.limit_set_month,
                            record.delay_min,
                            record.delay_max,
                            record.priority,
                            record.week_constraint ? 1 : 0,
                            record.day_constraint ? 1 : 0,
                            record.active ? 1 : 0,
                            record.calls_made_day,
                            record.calls_made_week,
                            record.calls_made_month
                        )
                    } else if (liteDate > pgDate) {
                        await updateRecord(
                            'ApiLimitsAndUsage',
                            record.id,
                            { 
                                calls_made_day: matchingLiteRecord.calls_made_day, 
                                calls_made_week: matchingLiteRecord.calls_made_week,
                                calls_made_month: matchingLiteRecord.calls_made_month,
                                limit_set_day: matchingLiteRecord.limit_set_day,
                                limit_set_week: matchingLiteRecord.limit_set_week,
                                limit_set_month: matchingLiteRecord.limit_set_month,
                                delay_min: matchingLiteRecord.delay_min,
                                delay_max: matchingLiteRecord.delay_max,
                                priority: matchingLiteRecord.priority,
                                week_constraint: matchingLiteRecord.week_constraint === 1,
                                day_constraint: matchingLiteRecord.day_constraint === 1,
                                active: matchingLiteRecord.active === 1
                            },
                            this.logger
                        )
                    }
                } catch (err) {
                    this.logger.error(`Failed to sync record ${record.id}`, err)
                    throw err
                }
            }

            if (cleanup) {
                try {
                    this.logger.info('Starting cleanup method')
                    await this.apiCleanup()
                    this.logger.info(`Cleanup complete, attempting resync retry: ${retry + 1}`)    
                    return { success: false, retry: retry + 1 } // Fixed increment
                } catch (err) {
                    this.logger.error(`Cleanup failed for process ${this.id}`, err)
                    throw err
                }
            }

            return { success: true, retry }

        } catch (err) {
            this.logger.error('api sync method failed', {
                error: err.message,
                stack: err.stack,
                workerId: this.id
            });
            throw err;
        }
    }
}

module.exports = { apiSyncMethod }