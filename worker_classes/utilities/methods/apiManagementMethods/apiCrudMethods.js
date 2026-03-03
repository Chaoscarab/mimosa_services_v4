
async function getApiMethod(apiLabel) {
    try{
        // Debug logging
        if (this.logger) {
            this.logger.debug('getApiMethod called with apiLabel:', apiLabel);
            this.logger.debug('Worker context - id:', this.id, 'sqlite available:', !!this.sqlite);
        }
        
        if (!this.sqlite || !this.sqlite.helpers) {
            throw new Error('SQLite connection or helpers not available in worker context');
        }
        
        const records = await this.sqlite.helpers.getApiLimitsByJob(this.id, apiLabel);
        if (!records || records.length === 0) {
            throw new Error(`No API method found for label: ${apiLabel}`);
        }
        return records[0]; // Return the first matching record

    }catch (error) {
        if (this.logger) {
            this.logger.error('Get API Method error:', error);
        } else {
            console.error('Get API Method error (no logger):', error);
        }
        throw error;
    }

}


module.exports = {
    getApiMethod
};