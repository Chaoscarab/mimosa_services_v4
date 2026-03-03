/**
 * Global shutdown state management
 * Prevents logging to closed Winston streams during graceful shutdown
 */

let isShuttingDown = false;

module.exports = {
    isShuttingDown: () => isShuttingDown,
    setShuttingDown: (value) => {
        isShuttingDown = value;
    }
};
