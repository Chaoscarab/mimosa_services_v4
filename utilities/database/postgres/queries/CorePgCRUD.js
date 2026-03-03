const { pool } = require('../pool');
const config = require("@config")
const {createId} = require('@paralleldrive/cuid2')
const { databaseCircuitBreaker } = require('./CircuitBreaker');

class DatabaseError extends Error {
    constructor(message, operation, tableName, error) {
        super(message)
        this.name = 'DatabaseError'
        this.operation = operation
        this.tableName = tableName
        this.originalError = error
    }
}

const SLOW_QUERY_THRESHOLD = 1000; // 1 second

const monitorQuery = async (query, client, logger) => {
    const startTime = Date.now();
    try {
        const result = await client.query(query);
        const duration = Date.now() - startTime;
        
        if (duration > SLOW_QUERY_THRESHOLD) {
            logger.warn('Slow query detected', {
                duration,
                query: query.text,
                params: query.values
            });
        }
        
        return result;
    } catch (error) {
        const duration = Date.now() - startTime;
        logger.error('Query failed', {
            duration,
            query: query.text,
            params: query.values,
            error: error.message
        });
        throw error;
    }
};

const healthCheck = async (logger) => {
    const circuitState = databaseCircuitBreaker.getState();
    
    try {
        // Only actually check the database if circuit is not OPEN
        if (circuitState !== 'OPEN') {
            const client = await pool.connect();
            try {
                const startTime = Date.now();
                await client.query('SELECT 1');
                return {
                    status: 'healthy',
                    latency: Date.now() - startTime,
                    circuitBreaker: circuitState,
                    timestamp: new Date().toISOString()
                };
            } finally {
                client.release();
            }
        } else {
            return {
                status: 'unhealthy',
                error: 'Circuit breaker is open',
                circuitBreaker: circuitState,
                timestamp: new Date().toISOString()
            };
        }
    } catch (error) {
        logger.error('Health check failed', error);
        return {
            status: 'unhealthy',
            error: error.message,
            circuitBreaker: circuitState,
            timestamp: new Date().toISOString()
        };
    }
};

const validateInput = (tableName, data) => {
    if (!tableName || typeof tableName !== 'string') {
        throw new DatabaseError(
            'Invalid table name',
            'VALIDATE',
            tableName,
            new Error('Table name must be a string')
        );
    }
    if (!data || typeof data !== 'object') {
        throw new DatabaseError(
            'Invalid data object',
            'VALIDATE',
            tableName,
            new Error('Data must be an object')
        );
    }
    if (data.id && typeof data.id !== 'string') {
        throw new DatabaseError(
            'Invalid ID format',
            'VALIDATE',
            tableName,
            new Error('ID must be a string')
        )
    }
}

const withTransaction = async (callback) => {
    const client = await pool.connect()
    try {
        await client.query('BEGIN')
        // Add statement timeout
        await client.query('SET statement_timeout = 30000') // 30 seconds
        const result = await callback(client)
        await client.query('COMMIT')
        return result
    } catch (error) {
        await client.query('ROLLBACK')
        throw error
    } finally {
        client.release()
    }
}


const createRecord = async (tableName, obj, logger) => {
    validateInput(tableName, obj);
    
    //tableName: string, obj: {[key: string]: any}
    let x = 1;
    let queryArgs = '';
    let queryValues = '$1,';
    let values = [createId()];
    let valueID = 'id, ';
    let date = `"createdAt", "updatedAt"`;
    let now = `NOW(), NOW()`;
    let type = 'table';

    if(config.pg.joinTables.includes(tableName)){
        queryValues = '';
        valueID = '';
        values = [];
        x = 0;
        date = ``;
        now = ``;
        type = 'join';  
    }
    
    // Check if table doesn't have timestamp columns
    if(config.pg.noTimestampTables && config.pg.noTimestampTables.includes(tableName)){
        date = ``;
        now = ``;
    }

    let length = Object.keys(obj).length;

    for(let key in obj){
        x++;
        queryValues = queryValues + `$${x},`;
        values.push(obj[key]);
        queryArgs = queryArgs + `"${key}", `;
    }
    
    // Remove trailing commas if no timestamps
    if(!date){
        queryArgs = queryArgs.trimEnd().slice(0, -1); // Remove trailing ", "
        queryValues = queryValues.slice(0, -1); // Remove trailing ","
    }
    
    // Use executeWithRetry to wrap the entire operation
    return executeWithRetry(async () => {
        return withTransaction(async (client) => {
            try {
                const startTime = Date.now();
                const query = {
                    text: `INSERT INTO "${tableName}" 
                           (${valueID}${queryArgs}${date}) 
                           VALUES (${queryValues}${now}) 
                           RETURNING *`,
                    values: values
                };
                const result = await monitorQuery(query, client, logger);
                logger.info(`Query execution time: ${Date.now() - startTime}ms`);
                return {
                    success: true,
                    data: result.rows,
                    rowCount: result.rowCount
                };
            } catch (error) {
                throw new DatabaseError(
                    'Failed to create record',
                    'CREATE',
                    tableName,
                    error
                );
            }
        });
    }, undefined, logger);
};

const readRecord = async (tableName, obj, logger) => {
    validateInput(tableName, obj);
    
    // Use executeWithRetry to wrap the entire operation
    return executeWithRetry(async () => {
        return withTransaction(async (client) => {
            let x = 0;
            let filter = '';
            let values = [];
            let objectLength = Object.keys(obj).length;
            
            for(let key in obj){
                x++;
                filter += `"${key}" = $${x}`;
                if(objectLength != x){
                    filter += ' AND';
                }
                values.push(obj[key]);
            }

            try {
                const query = {
                    text: `SELECT * FROM "${tableName}" WHERE ${filter}`,
                    values: values
                };
                const startTime = Date.now();
                const result = await monitorQuery(query, client, logger);
                logger.info(`Query execution time: ${Date.now() - startTime}ms`);
                return {
                    success: true,
                    data: result.rows,
                    rowCount: result.rowCount
                };
            } catch (error) {
                throw new DatabaseError(
                    'Failed to read record',
                    'READ',
                    tableName,
                    error
                );
            }
        });
    }, undefined, logger);
};

const rawQuery = async (query, logger) => {
    // Use executeWithRetry to wrap the entire operation
    return executeWithRetry(async () => {
        return withTransaction(async (client) => {
            try {
                const startTime = Date.now();
                const result = await monitorQuery(query, client, logger);
                logger.info(`Query execution time: ${Date.now() - startTime}ms`);
                return {
                    success: true,
                    data: result.rows,
                    rowCount: result.rowCount
                };
            } catch (error) {
                throw new DatabaseError(
                    'Failed to execute raw query',
                    'RAW_QUERY',
                    'N/A',
                    error
                );
            }
        });
    }, undefined, logger);
};

const deleteRecord = async (tableName, id, logger) => {
    // Use executeWithRetry to wrap the entire operation
    return executeWithRetry(async () => {
        return withTransaction(async (client) => {
            try {
                const query = {
                    text: `DELETE FROM "${tableName}" WHERE id = $1 RETURNING *`,
                    values: [id]
                };
                const startTime = Date.now();
                const result = await monitorQuery(query, client, logger);
                logger.info(`Query execution time: ${Date.now() - startTime}ms`);
                return {
                    success: true,
                    data: result.rows,
                    rowCount: result.rowCount
                };
            } catch (error) {
                throw new DatabaseError(
                    'Failed to delete record',
                    'DELETE',
                    tableName,
                    error
                );
            }
        });
    }, undefined, logger);
};

const deleteManyRecords = async (tableName, fields, logger) => {
    // fields: {id: [id1, id2, ...]} or {fieldName: [val1, val2, ...]}

    // Use executeWithRetry to wrap the entire operation
    return executeWithRetry(async () => {
        return withTransaction(async (client) => {
            try {

                let parameters = '';
                let values = [];
                let paramIndex = 0;
                
                for(let key in fields){
                    paramIndex++;
                    // Pass arrays as single parameter for ANY() operator
                    parameters += `"${key}" = ANY($${paramIndex})`;
                    values.push(fields[key]);
                    
                    if(Object.keys(fields).length > 1 && paramIndex < Object.keys(fields).length){
                        parameters += ' AND ';
                    }
                }
                

                const query = {
                    text: `DELETE FROM "${tableName}" WHERE ${parameters} RETURNING *`,
                    values: values
                };
                const startTime = Date.now();
                const result = await monitorQuery(query, client, logger);
                logger.info(`Query execution time: ${Date.now() - startTime}ms`);
                return {
                    success: true,
                    data: result.rows,
                    rowCount: result.rowCount
                };
            } catch (error) {
                throw new DatabaseError(
                    'Failed to delete records',
                    'DELETE',
                    tableName,
                    error
                );
            }
        });
    }, undefined, logger);
};

const updateRecord = async(tableName, id, values, logger)  => {
    validateInput(tableName, values);
    
    // Use executeWithRetry to wrap the entire operation
    return executeWithRetry(async () => {
        return withTransaction(async (client) => {
            try {
                let queryText = ``;
                let parameters = [];
                
                let keys = Object.keys(values);
                keys.forEach((key, index) => {
                    queryText += `"${key}" = $${index + 1}${index < keys.length - 1 ? ',' : ''}`;
                    parameters.push(values[key]);
                });
                
                const query = {
                    text: `UPDATE "${tableName}" 
                           SET ${queryText}
                           WHERE id = $${parameters.length + 1}
                           RETURNING *`,
                    values: [...parameters, id]
                };
                const startTime = Date.now();
                const result = await monitorQuery(query, client, logger);
                logger.info(`Query execution time: ${Date.now() - startTime}ms`);
                return {
                    success: true,
                    data: result.rows,
                    rowCount: result.rowCount
                };
            } catch (error) {
                throw new DatabaseError(
                    'Failed to update record',
                    'UPDATE',
                    tableName,
                    error
                );
            }
        });
    }, undefined, logger);
};

const executeWithRetry = async (operation, maxRetries = 3, logger) => {
    // Wrap the operation with circuit breaker
    return databaseCircuitBreaker.execute(async () => {
        let lastError;
        for (let attempt = 1; attempt <= maxRetries; attempt++) {
            try {
                return await operation();
            } catch (error) {
                lastError = error;
                // Only retry on specific error codes (connection issues, deadlocks)
                if ((error.code === '40001' || error.code === '40P01') && attempt < maxRetries) {
                    logger?.warn(`Retry attempt ${attempt}/${maxRetries} after error code ${error.code}`);
                    await new Promise(resolve => setTimeout(resolve, attempt * 100));
                    continue;
                }
                throw error;
            }
        }
        throw lastError;
    }, logger);
};

const resetCircuitBreaker = (logger) => {
    databaseCircuitBreaker.reset(logger);
    logger.info('Circuit breaker manually reset');
    return { success: true, message: 'Circuit breaker reset' };
};

module.exports = {
    resetCircuitBreaker,
    createRecord,
    readRecord,
    deleteRecord,
    deleteManyRecords,
    updateRecord,
    healthCheck,
    rawQuery
};