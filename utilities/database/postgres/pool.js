const { Pool } = require('pg')
const config = require('@config');
const { AppLogger } = require('../../winston/winston');



const pool = new Pool(config.pg.config)

const dbLogger = new AppLogger({
    ...config.winston, 
    logDir: `${config.winston.logDir}/pool`
});

pool.on('connect', () => {
    dbLogger.info('New client connected to pool');
});

pool.on('error', (err) => {
    dbLogger.error('Unexpected pool error', err);
});

// Add graceful shutdown
const closePool = async () => {
    try {
        await pool.end();
        dbLogger.info('Pool has ended');
    } catch (error) {
        dbLogger.error('Error closing pool', error);
        throw error;
    }
};

module.exports = { pool, closePool };