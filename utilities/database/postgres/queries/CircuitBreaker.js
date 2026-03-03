/**
 * Circuit Breaker implementation for database operations
 * Prevents cascading failures during database outages
 */
class CircuitBreaker {
    constructor(options = {}) {
        this.STATES = {
            CLOSED: 'CLOSED',        // Normal operation - requests go through
            OPEN: 'OPEN',            // Circuit is open - fail fast without trying
            HALF_OPEN: 'HALF_OPEN'   // Testing if system has recovered
        };
        
        this.failureThreshold = options.failureThreshold || 5;
        this.resetTimeout = options.resetTimeout || 30000; // 30 seconds
        this.halfOpenLimit = options.halfOpenLimit || 1;
        this.halfOpenSuccessesNeeded = options.halfOpenSuccessesNeeded || 2;
        
        this.state = this.STATES.CLOSED;
        this.failureCount = 0;
        this.lastFailureTime = null;
        this.halfOpenSuccesses = 0;
        this.halfOpenAttempts = 0;
        
        this.listeners = {
            stateChange: []
        };
    }
    
    /**
     * Execute a function through the circuit breaker
     */
    async execute(fn, logger) {
        // If circuit is open, only allow limited test requests after timeout
        if (this.state === this.STATES.OPEN) {
            const now = Date.now();
            if (now - this.lastFailureTime < this.resetTimeout) {
                logger?.error('Circuit is OPEN - failing fast');
                throw new Error('Circuit breaker is open - database is unavailable');
            } else {
                // Move to half-open state to test the waters
                this._changeState(this.STATES.HALF_OPEN, logger);
            }
        }
        
        // Limit concurrent requests during HALF_OPEN state
        if (this.state === this.STATES.HALF_OPEN) {
            this.halfOpenAttempts++;
            if (this.halfOpenAttempts > this.halfOpenLimit) {
                this.halfOpenAttempts--;
                logger?.warn('Too many half-open attempts - failing fast');
                throw new Error('Circuit breaker is half-open - too many test requests');
            }
        }
        
        try {
            const result = await fn();
            this._onSuccess(logger);
            return result;
        } catch (error) {
            this._onFailure(error, logger);
            throw error;
        } finally {
            if (this.state === this.STATES.HALF_OPEN) {
                this.halfOpenAttempts--;
            }
        }
    }
    
    /**
     * Handle successful operations
     */
    _onSuccess(logger) {
        if (this.state === this.STATES.HALF_OPEN) {
            this.halfOpenSuccesses++;
            logger?.info(`Half-open success: ${this.halfOpenSuccesses}/${this.halfOpenSuccessesNeeded}`);
            
            if (this.halfOpenSuccesses >= this.halfOpenSuccessesNeeded) {
                this._changeState(this.STATES.CLOSED, logger);
                this.halfOpenSuccesses = 0;
            }
        } else if (this.state === this.STATES.CLOSED) {
            // Reset failure count on success during normal operation
            this.failureCount = 0;
        }
    }
    
    /**
     * Handle failed operations
     */
    _onFailure(error, logger) {
        this.lastFailureTime = Date.now();
        
        if (this.state === this.STATES.HALF_OPEN) {
            // Any failure in half-open state reopens the circuit
            this._changeState(this.STATES.OPEN, logger);
            this.halfOpenSuccesses = 0;
        } else if (this.state === this.STATES.CLOSED) {
            this.failureCount++;
            logger?.warn(`Circuit breaker failure count: ${this.failureCount}/${this.failureThreshold}`);
            
            if (this.failureCount >= this.failureThreshold) {
                this._changeState(this.STATES.OPEN, logger);
            }
        }
    }
    
    /**
     * Change the circuit state
     */
    _changeState(newState, logger) {
        const previousState = this.state;
        this.state = newState;
        
        logger?.info(`Circuit state changed from ${previousState} to ${newState}`);
        
        // Notify listeners
        this.listeners.stateChange.forEach(listener => {
            try {
                listener(newState, previousState);
            } catch (error) {
                logger?.error('Error in circuit breaker state change listener', error);
            }
        });
    }
    
    /**
     * Reset the circuit breaker to closed state
     */
    reset(logger) {
        this.failureCount = 0;
        this.halfOpenSuccesses = 0;
        this.halfOpenAttempts = 0;
        this._changeState(this.STATES.CLOSED, logger);
    }
    
    /**
     * Get current state
     */
    getState() {
        return this.state;
    }
    
    /**
     * Add state change listener
     */
    onStateChange(listener) {
        this.listeners.stateChange.push(listener);
        return () => {
            this.listeners.stateChange = this.listeners.stateChange.filter(l => l !== listener);
        };
    }
}

// Create a singleton circuit breaker for the database
const databaseCircuitBreaker = new CircuitBreaker({
    failureThreshold: 5,           // Open after 5 consecutive failures
    resetTimeout: 30000,           // Try again after 30 seconds
    halfOpenLimit: 1,              // Only allow 1 request through in half-open state
    halfOpenSuccessesNeeded: 2     // Need 2 successful requests to close circuit
});

module.exports = { CircuitBreaker, databaseCircuitBreaker };