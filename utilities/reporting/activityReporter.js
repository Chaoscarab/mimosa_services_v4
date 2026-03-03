const fs = require('fs');
const path = require('path');

/**
 * Activity Reporter - Maintains a structured activity report in a JSON file
 * Updates in real-time as worker executes tasks
 */

class ActivityReporter {
    constructor(reportFilePath, logger = null) {
        this.reportFilePath = reportFilePath || path.join(__dirname, '../../testLogs/activity-report.json');
        this.logger = logger;
        this.ensureFileExists();
    }

    /**
     * Ensure the report file exists, create if it doesn't
     */
    ensureFileExists() {
        try {
            // Ensure directory exists
            const dir = path.dirname(this.reportFilePath);
            if (!fs.existsSync(dir)) {
                fs.mkdirSync(dir, { recursive: true });
                if (this.logger) {
                    this.logger.info(`Created report directory: ${dir}`);
                }
            }

            // Check if file exists
            if (!fs.existsSync(this.reportFilePath)) {
                const initialReport = this.createInitialReport();
                this.writeReport(initialReport);
                if (this.logger) {
                    this.logger.info(`Created new activity report file: ${this.reportFilePath}`);
                }
            }
        } catch (error) {
            if (this.logger) {
                this.logger.error('Error ensuring report file exists:', error);
            }
            throw error;
        }
    }

    /**
     * Create the initial report structure
     */
    createInitialReport() {
        return {
            metadata: {
                createdAt: new Date().toISOString(),
                lastUpdated: new Date().toISOString(),
                version: '1.0.0'
            },
            testInfo: {
                testId: null,
                startDate: null,
                endDate: null,
                totalDays: 0
            },
            days: {},
            weeklySummary: {},
            monthlySummary: {},
            retryStatistics: {
                totalAttempts: 0,
                totalSuccesses: 0,
                totalFailures: 0,
                byDay: {}
            }
        };
    }

    /**
     * Read the current report from file
     */
    readReport() {
        try {
            const fileContent = fs.readFileSync(this.reportFilePath, 'utf-8');
            const report = JSON.parse(fileContent);
            
            if (this.logger) {
                this.logger.debug('Activity report loaded', {
                    days: Object.keys(report.days || {}).length,
                    lastUpdated: report.metadata?.lastUpdated
                });
            }
            
            return report;
        } catch (error) {
            if (this.logger) {
                this.logger.error('Error reading activity report:', error);
            }
            // Return initial report if file is corrupted
            return this.createInitialReport();
        }
    }

    /**
     * Write the report to file
     */
    writeReport(report) {
        try {
            // Update metadata
            report.metadata.lastUpdated = new Date().toISOString();
            
            // Write to file with pretty formatting
            fs.writeFileSync(
                this.reportFilePath,
                JSON.stringify(report, null, 2),
                'utf-8'
            );
            
            if (this.logger) {
                this.logger.debug('Activity report updated successfully');
            }
        } catch (error) {
            if (this.logger) {
                this.logger.error('Error writing activity report:', error);
            }
            throw error;
        }
    }

    /**
     * Update the report with new data
     */
    updateReport(updateFunction) {
        try {
            // Read current report
            const report = this.readReport();
            
            if (this.logger) {
                this.logger.debug('Current report state before update:', {
                    totalDays: Object.keys(report.days || {}).length,
                    totalWeeks: Object.keys(report.weeklySummary || {}).length
                });
            }
            
            // Apply update function
            const updatedReport = updateFunction(report);
            
            if (this.logger) {
                this.logger.debug('Report state after update:', {
                    totalDays: Object.keys(updatedReport.days || {}).length,
                    totalWeeks: Object.keys(updatedReport.weeklySummary || {}).length
                });
            }
            
            // Write updated report
            this.writeReport(updatedReport);
            
            return updatedReport;
        } catch (error) {
            if (this.logger) {
                this.logger.error('Error updating activity report:', error);
            }
            throw error;
        }
    }

    /**
     * Initialize test information
     */
    initializeTest(testId, startDate) {
        return this.updateReport(report => {
            report.testInfo.testId = testId;
            report.testInfo.startDate = startDate;
            return report;
        });
    }

    /**
     * Log a day's activity
     */
    logDayActivity(dayNumber, dayOfWeek, date, tranches) {
        return this.updateReport(report => {
            if (!report.days[dayNumber]) {
                report.days[dayNumber] = {
                    dayNumber,
                    dayOfWeek,
                    date,
                    tranches: [],
                    apiTotals: {},
                    retries: {
                        attempts: 0,
                        successes: 0,
                        failures: 0
                    }
                };
            }
            
            const day = report.days[dayNumber];
            day.tranches = tranches;
            
            // Calculate daily API totals
            day.apiTotals = {};
            tranches.forEach(tranche => {
                Object.keys(tranche.apiCalls || {}).forEach(apiName => {
                    if (!day.apiTotals[apiName]) {
                        day.apiTotals[apiName] = 0;
                    }
                    day.apiTotals[apiName] += tranche.apiCalls[apiName];
                });
            });
            
            // Update test info
            report.testInfo.totalDays = Math.max(report.testInfo.totalDays, dayNumber);
            report.testInfo.endDate = date;
            
            return report;
        });
    }

    /**
     * Log API call for a specific day and tranche
     */
    logApiCall(dayNumber, trancheNumber, apiName, callCount = 1) {
        return this.updateReport(report => {
            if (!report.days[dayNumber]) {
                report.days[dayNumber] = {
                    dayNumber,
                    tranches: [],
                    apiTotals: {},
                    retries: { attempts: 0, successes: 0, failures: 0 }
                };
            }
            
            const day = report.days[dayNumber];
            
            // Ensure tranche exists
            while (day.tranches.length <= trancheNumber) {
                day.tranches.push({
                    number: day.tranches.length,
                    tasks: [],
                    apiCalls: {},
                    retries: {},
                    waitTime: 0
                });
            }
            
            const tranche = day.tranches[trancheNumber];
            
            // Add API call
            if (!tranche.apiCalls[apiName]) {
                tranche.apiCalls[apiName] = 0;
            }
            tranche.apiCalls[apiName] += callCount;
            
            // Update daily total
            if (!day.apiTotals[apiName]) {
                day.apiTotals[apiName] = 0;
            }
            day.apiTotals[apiName] += callCount;
            
            return report;
        });
    }

    /**
     * Log a retry attempt
     */
    logRetry(dayNumber, trancheNumber, apiName, success) {
        return this.updateReport(report => {
            if (!report.days[dayNumber]) return report;
            
            const day = report.days[dayNumber];
            if (!day.tranches[trancheNumber]) return report;
            
            const tranche = day.tranches[trancheNumber];
            
            // Initialize retry tracking
            if (!tranche.retries[apiName]) {
                tranche.retries[apiName] = { attempts: 0, successes: 0, failures: 0 };
            }
            
            tranche.retries[apiName].attempts++;
            if (success) {
                tranche.retries[apiName].successes++;
            } else {
                tranche.retries[apiName].failures++;
            }
            
            // Update day totals
            day.retries.attempts++;
            if (success) {
                day.retries.successes++;
            } else {
                day.retries.failures++;
            }
            
            // Update global statistics
            report.retryStatistics.totalAttempts++;
            if (success) {
                report.retryStatistics.totalSuccesses++;
            } else {
                report.retryStatistics.totalFailures++;
            }
            
            if (!report.retryStatistics.byDay[dayNumber]) {
                report.retryStatistics.byDay[dayNumber] = { attempts: 0, successes: 0, failures: 0 };
            }
            report.retryStatistics.byDay[dayNumber].attempts++;
            if (success) {
                report.retryStatistics.byDay[dayNumber].successes++;
            } else {
                report.retryStatistics.byDay[dayNumber].failures++;
            }
            
            return report;
        });
    }

    /**
     * Calculate weekly and monthly summaries
     */
    calculateSummaries(startDayOfWeek = 0) {
        return this.updateReport(report => {
            report.weeklySummary = {};
            report.monthlySummary = {};
            
            const sortedDays = Object.keys(report.days)
                .map(Number)
                .sort((a, b) => a - b);
            
            let currentWeek = 1;
            
            sortedDays.forEach((dayNum, index) => {
                const day = report.days[dayNum];
                
                // Calculate day of week (0 = Sunday)
                const dayOfWeek = (startDayOfWeek + dayNum - 1) % 7;
                
                // Increment week on Sunday (except first day)
                if (dayOfWeek === 0 && index > 0) {
                    currentWeek++;
                }
                
                // Initialize week if needed
                if (!report.weeklySummary[currentWeek]) {
                    report.weeklySummary[currentWeek] = {
                        weekNumber: currentWeek,
                        apiCalls: {},
                        retries: { attempts: 0, successes: 0, failures: 0 },
                        totalCalls: 0
                    };
                }
                
                const week = report.weeklySummary[currentWeek];
                
                // Add day's API calls to week
                Object.keys(day.apiTotals || {}).forEach(apiName => {
                    if (!week.apiCalls[apiName]) {
                        week.apiCalls[apiName] = 0;
                    }
                    week.apiCalls[apiName] += day.apiTotals[apiName];
                    
                    // Add to monthly totals
                    if (!report.monthlySummary[apiName]) {
                        report.monthlySummary[apiName] = 0;
                    }
                    report.monthlySummary[apiName] += day.apiTotals[apiName];
                });
                
                // Add retries to week
                week.retries.attempts += day.retries.attempts;
                week.retries.successes += day.retries.successes;
                week.retries.failures += day.retries.failures;
            });
            
            // Calculate total calls per week
            Object.keys(report.weeklySummary).forEach(weekNum => {
                const week = report.weeklySummary[weekNum];
                week.totalCalls = Object.values(week.apiCalls).reduce((sum, calls) => sum + calls, 0);
            });
            
            return report;
        });
    }

    /**
     * Get current report
     */
    getReport() {
        return this.readReport();
    }

    /**
     * Reset report (for testing)
     */
    reset() {
        const initialReport = this.createInitialReport();
        this.writeReport(initialReport);
        if (this.logger) {
            this.logger.info('Activity report reset');
        }
        return initialReport;
    }
}

module.exports = { ActivityReporter };
