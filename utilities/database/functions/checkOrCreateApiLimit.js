const { readRecord, createRecord } = require('../postgres/queries/CorePgCRUD');



async function checkOrCreateApiLimit(apiObject, mediaAccountId, overrides = {}, logger) {
    try {
        // Validate inputs
        if (!apiObject || typeof apiObject !== 'object') {
            throw new Error('apiObject must be a valid object');
        }
        if (!apiObject.label || typeof apiObject.label !== 'string') {
            throw new Error('apiObject.label must be a valid string');
        }
        if (!mediaAccountId || typeof mediaAccountId !== 'string') {
            throw new Error('mediaAccountId must be a valid string');
        }
        if (!logger) {
            throw new Error('logger is required');
        }

        logger.info(`Checking for ApiLimitsAndUsage record`, {
            apiLabel: apiObject.label,
            mediaAccountId
        });

        // Check if record exists
        const existingRecords = await readRecord(
            "ApiLimitsAndUsage",
            {
                mediaAccountId: mediaAccountId,
                apiLabel: apiObject.label
            },
            logger
        );

        // If record exists, return true with the record
        if (existingRecords && existingRecords.data && existingRecords.data.length > 0) {
            logger.info(`ApiLimitsAndUsage record already exists`, {
                apiLabel: apiObject.label,
                mediaAccountId,
                recordId: existingRecords.data[0].id
            });
            return {
                exists: true,
                record: existingRecords.data[0]
            };
        }

        // Record doesn't exist, prepare data for creation
        logger.info(`ApiLimitsAndUsage record not found, creating new record`, {
            apiLabel: apiObject.label,
            mediaAccountId
        });

        // Prepare the data object matching the Prisma schema
        const recordData = {
            apiLabel: apiObject.label,
            mediaAccountId: mediaAccountId,
            calls_made_day: 0,
            calls_made_week: 0,
            limit_day: apiObject.limit_day,
            limit_week: apiObject.limit_week,
            // Set limit_set_day and limit_set_week only if overrides are provided
            limit_set_day: overrides.set_day !== undefined ? overrides.set_day : null,
            limit_set_week: overrides.set_week !== undefined ? overrides.set_week : null,
            // Map constraint fields from config
            week_constraint: apiObject.week_constraints || false,
            day_constraint: apiObject.day_constraints || false,
            active: true // Default to active when creating
        };

        // Create the record
        const createResult = await createRecord("ApiLimitsAndUsage", recordData, logger);

        if (!createResult || !createResult.success) {
            throw new Error('Failed to create ApiLimitsAndUsage record');
        }

        logger.info(`ApiLimitsAndUsage record created successfully`, {
            apiLabel: apiObject.label,
            mediaAccountId,
            recordId: createResult.data[0]?.id
        });

        return {
            exists: false,
            record: createResult.data[0] || recordData
        };

    } catch (error) {
        logger.error('checkOrCreateApiLimit failed', {
            error: error.message,
            stack: error.stack,
            apiLabel: apiObject?.label,
            mediaAccountId
        });
        throw error;
    }
}

module.exports = { checkOrCreateApiLimit };
