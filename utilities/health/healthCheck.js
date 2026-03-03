/**
 * Health check utility for checking the status of various system components
 */

const { getIO } = require('../../socket/ioServer');
const { getManager } = require('../../socket/ioServer');

/**
 * Performs health checks on system components
 * @param {Object} logger - Logger instance to use
 * @returns {Object} - Health check results with status for each component
 */
async function performHealthChecks(logger) {
  const results = {
    status: 'pass',
    components: {
      uptime: {
        status: 'pass',
        value: process.uptime(),
        unit: 'seconds'
      },
      socketIO: {
        status: 'unknown'
      },
      workerManager: {
        status: 'unknown'
      },
      memory: {
        status: 'pass',
        usage: {
          total: Math.round(process.memoryUsage().rss / 1024 / 1024),
          heapTotal: Math.round(process.memoryUsage().heapTotal / 1024 / 1024),
          heapUsed: Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
          unit: 'MB'
        }
      }
    },
    timestamp: new Date().toISOString()
  };

  try {
    // Check Socket.IO
    const io = getIO();
    if (io && io.sockets) {
      results.components.socketIO = {
        status: 'pass',
        connectedClients: io.sockets?.sockets?.size || 0
      };
    } else {
      results.components.socketIO = {
        status: 'fail',
        message: 'Socket.IO not initialized'
      };
      results.status = 'warn';
    }

    // Check Worker Manager
    const manager = getManager();
    if (manager) {
      try {
        // Get count of active workers
        const activeWorkers = manager.processes ? manager.processes.size : 0;
        
        results.components.workerManager = {
          status: 'pass',
          activeWorkers: activeWorkers
        };
      } catch (err) {
        results.components.workerManager = {
          status: 'fail',
          message: 'Worker manager error: ' + err.message
        };
        results.status = 'warn';
      }
    } else {
      results.components.workerManager = {
        status: 'fail',
        message: 'Worker manager not initialized'
      };
      results.status = 'warn';
    }

    // Add additional checks as needed
    // - Database connections
    // - External API connectivity
    // - Queue status
    // - Cache status

    return results;
  } catch (error) {
    logger.error('Error during health check:', error);
    results.status = 'fail';
    results.error = error.message;
    return results;
  }
}

module.exports = {
  performHealthChecks
};
