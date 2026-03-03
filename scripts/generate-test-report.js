const fs = require('fs');
const path = require('path');

/**
 * Generate a comprehensive test worker activity report
 * Analyzes worker logs and creates a detailed breakdown by day, tranche, tasks, and API usage
 */

class TestReportGenerator {
  constructor(logFilePath, outputPath, logger = null) {
    // logFilePath can be a single file, a directory, or an array of files
    this.logFilePath = logFilePath;
    this.outputPath = outputPath || path.join(__dirname, '../testLogs/test-activity-report.txt');
    this.dailyData = {};
    this.weeklyTotals = {};
    this.monthlyTotals = {};
    this.currentWeek = 1;
    this.logFiles = [];
    this.logger = logger;
    this.testStartDate = null; // Track when the test actually started
    this.retryStats = {}; // Track retry statistics by day
  }

  /**
   * Resolve log files from path (can be file, directory, or array)
   */
  resolveLogFiles() {
    if (Array.isArray(this.logFilePath)) {
      this.logFiles = this.logFilePath.filter(file => fs.existsSync(file));
      return;
    }

    const stats = fs.statSync(this.logFilePath);
    
    if (stats.isDirectory()) {
      // Read all .log files from directory
      const files = fs.readdirSync(this.logFilePath);
      this.logFiles = files
        .filter(file => file.endsWith('.log'))
        .map(file => path.join(this.logFilePath, file))
        .sort(); // Sort to ensure chronological order
    } else if (stats.isFile()) {
      this.logFiles = [this.logFilePath];
    }

    if (this.logFiles.length === 0) {
      throw new Error('No log files found');
    }
  }

  /**
   * Parse log file and extract worker activity data
   */
  parseLogFile() {
    try {
      this.resolveLogFiles();
      
      if (this.logger) {
        this.logger.info(`Found ${this.logFiles.length} log file(s) to process`);
        this.logFiles.forEach(file => this.logger.info(`  - ${path.basename(file)}`));
      }
      
      // Parse all log files in order
      for (const logFile of this.logFiles) {
        if (this.logger) {
          this.logger.info(`Processing: ${path.basename(logFile)}`);
        }
        this.parseLogFileContent(logFile);
      }
      
      this.calculateWeeklyAndMonthlyTotals();
    } catch (error) {
      if (this.logger) {
        this.logger.error('Error parsing log files:', error);
      }
      throw error;
    }
  }

  /**
   * Parse a single log file's content
   */
  parseLogFileContent(logFilePath) {
    try {
      const logContent = fs.readFileSync(logFilePath, 'utf-8');
      const lines = logContent.split('\n').filter(line => line.trim());

      let currentDay = null;
      let currentTranche = null;
      let testStartDate = null;

      for (const line of lines) {
        try {
          const logEntry = JSON.parse(line);
          const message = logEntry.message || '';
          const metadata = logEntry.metadata?.metadata || {};

          // Detect test start and day changes
          if (message.includes('Starting worker with test date')) {
            testStartDate = new Date(logEntry.timestamp);
            // Store the first test start date to calculate day of week
            if (!this.testStartDate && currentDay === null) {
              this.testStartDate = testStartDate;
            }
            currentDay = (metadata.dayCounter || 0) + 1;
            if (!this.dailyData[currentDay]) {
              this.dailyData[currentDay] = { tranches: [], date: testStartDate };
            }
            // Reset current tranche for new day
            currentTranche = null;
          }

          // Detect day progression from manager logs (backup)
          if (message.includes('Test day') && message.includes('complete')) {
            const dayMatch = message.match(/Test day (\d+) complete/);
            if (dayMatch) {
              const completedDay = parseInt(dayMatch[1]);
              if (!this.dailyData[completedDay]) {
                this.dailyData[completedDay] = { tranches: [], date: new Date(logEntry.timestamp) };
              }
            }
          }

          // Detect scheduled tranches - parse the scheduling info
          if (message.includes('Scheduled') && message.includes('tranches') && message.includes('callsArr')) {
            try {
              const jsonMatch = message.match(/\{.*callsArr.*\}/);
              if (jsonMatch) {
                const scheduleInfo = JSON.parse(jsonMatch[0]);
                if (scheduleInfo.callsArr && Array.isArray(scheduleInfo.callsArr)) {
                  // Ensure currentDay is set
                  if (!currentDay) {
                    currentDay = 1;
                  }
                  if (!this.dailyData[currentDay]) {
                    this.dailyData[currentDay] = { tranches: [], date: new Date(logEntry.timestamp) };
                  }
                  
                  // Clear existing tranches for this day to avoid duplicates
                  this.dailyData[currentDay].tranches = [];
                  
                  // Create tranches based on callsArr
                  scheduleInfo.callsArr.forEach((tranche, index) => {
                    if (Array.isArray(tranche) && tranche.length > 0) {
                      const trancheObj = {
                        number: index,
                        tasks: [],
                        totalWaitTime: 0,
                        waitBetweenTranches: 0,
                        apiCalls: {},
                        retries: {} // Track retries per API
                      };
                      // Add tasks from tranche
                      tranche.forEach(task => {
                        if (task.type && task.calls) {
                          trancheObj.tasks.push({
                            name: task.type,
                            apis: [{ name: task.type, calls: task.calls }],
                            timestamp: logEntry.timestamp
                          });
                          if (!trancheObj.apiCalls[task.type]) {
                            trancheObj.apiCalls[task.type] = 0;
                          }
                          trancheObj.apiCalls[task.type] += task.calls;
                        }
                      });
                      this.dailyData[currentDay].tranches.push(trancheObj);
                      // Set as current tranche for subsequent log entries
                      currentTranche = trancheObj;
                    }
                  });
                }
              }
            } catch (parseError) {
              // Skip if JSON parsing fails
              if (this.logger) {
                this.logger.debug(`Failed to parse schedule info: ${parseError.message}`);
              }
            }
          }

          // Detect task execution completion
          if (message.includes('sequence completed successfully') || 
              message.includes('created successfully')) {
            if (currentDay && this.dailyData[currentDay]) {
              // Find the most recent non-empty tranche for this day
              const dayTranches = this.dailyData[currentDay].tranches.filter(t => t.tasks.length > 0);
              const targetTranche = dayTranches[dayTranches.length - 1] || currentTranche;
              
              if (targetTranche) {
                if (message.includes('LinkedIn invite')) {
                  if (!targetTranche.apiCalls['LINKEDIN_INVITE_CLASSIC']) {
                    targetTranche.apiCalls['LINKEDIN_INVITE_CLASSIC'] = 0;
                  }
                  targetTranche.apiCalls['LINKEDIN_INVITE_CLASSIC'] += 1;
                } else if (message.includes('LinkedIn post')) {
                  if (!targetTranche.apiCalls['LINKEDIN_CREATE_POST']) {
                    targetTranche.apiCalls['LINKEDIN_CREATE_POST'] = 0;
                  }
                  targetTranche.apiCalls['LINKEDIN_CREATE_POST'] += 1;
                }
              }
            }
          }

          // Detect retry attempts
          if (message.includes('RETRY_ATTEMPT') || message.includes('RETRY_SUCCESS') || message.includes('RETRY_FAILED')) {
            if (currentDay && this.dailyData[currentDay]) {
              const dayTranches = this.dailyData[currentDay].tranches.filter(t => t.tasks.length > 0);
              const targetTranche = dayTranches[dayTranches.length - 1] || currentTranche;
              
              if (targetTranche) {
                // Initialize retry counters if needed
                if (!this.retryStats[currentDay]) {
                  this.retryStats[currentDay] = { attempts: 0, successes: 0, failures: 0 };
                }
                if (!targetTranche.retries['LINKEDIN_SEND_INVITE']) {
                  targetTranche.retries['LINKEDIN_SEND_INVITE'] = { attempts: 0, successes: 0, failures: 0 };
                }
                
                if (message.includes('RETRY_ATTEMPT')) {
                  targetTranche.retries['LINKEDIN_SEND_INVITE'].attempts++;
                  this.retryStats[currentDay].attempts++;
                } else if (message.includes('RETRY_SUCCESS')) {
                  targetTranche.retries['LINKEDIN_SEND_INVITE'].successes++;
                  this.retryStats[currentDay].successes++;
                } else if (message.includes('RETRY_FAILED')) {
                  targetTranche.retries['LINKEDIN_SEND_INVITE'].failures++;
                  this.retryStats[currentDay].failures++;
                }
              }
            }
          }

          // Detect API calls from fetch request logs
          if (message.includes('Performing LinkedIn search')) {
            if (currentDay && this.dailyData[currentDay]) {
              const dayTranches = this.dailyData[currentDay].tranches.filter(t => t.tasks.length > 0);
              const targetTranche = dayTranches[dayTranches.length - 1] || currentTranche;
              
              if (targetTranche) {
                if (!targetTranche.apiCalls['LINKEDIN_SEARCH']) {
                  targetTranche.apiCalls['LINKEDIN_SEARCH'] = 0;
                }
                targetTranche.apiCalls['LINKEDIN_SEARCH'] += 1;
              }
            }
          }

          if (message.includes('Sending LinkedIn invitation')) {
            if (currentDay && this.dailyData[currentDay]) {
              const dayTranches = this.dailyData[currentDay].tranches.filter(t => t.tasks.length > 0);
              const targetTranche = dayTranches[dayTranches.length - 1] || currentTranche;
              
              if (targetTranche) {
                if (!targetTranche.apiCalls['LINKEDIN_SEND_INVITE']) {
                  targetTranche.apiCalls['LINKEDIN_SEND_INVITE'] = 0;
                }
                targetTranche.apiCalls['LINKEDIN_SEND_INVITE'] += 1;
              }
            }
          }

          // Detect wait times from timeout handler
          if (message.includes('TimeoutHandler: Creating timeout')) {
            if (metadata.delay && currentTranche) {
              currentTranche.totalWaitTime += metadata.delay;
            }
          }

          // Detect sleep times
          if (message.includes('Worker sleeping for')) {
            const waitMatch = message.match(/sleeping for (\d+)ms/);
            if (waitMatch && currentTranche) {
              currentTranche.totalWaitTime += parseInt(waitMatch[1]);
            }
          }

          // Detect wakeup times
          if (message.includes('Worker wakeup initiated')) {
            if (metadata.waitTime && currentTranche) {
              currentTranche.totalWaitTime += metadata.waitTime;
            }
          }

        } catch (parseError) {
          // Skip invalid JSON lines
          continue;
        }
      }
    } catch (error) {
      if (this.logger) {
        this.logger.error(`Error parsing log file ${logFilePath}:`, error);
      }
      throw error;
    }
  }

  /**
   * Calculate weekly and monthly API call totals
   * Groups by actual week based on day-of-week (Sunday = start of week)
   */
  calculateWeeklyAndMonthlyTotals() {
    this.weeklyTotals = {};
    this.monthlyTotals = {};
    this.dayToWeekMap = {}; // Map day number to week number

    const sortedDays = Object.keys(this.dailyData).map(Number).sort((a, b) => a - b);

    let currentWeek = 1;
    
    sortedDays.forEach((day, index) => {
      // Calculate actual day of week from test start date
      let dayOfWeek;
      if (this.testStartDate) {
        const startDayOfWeek = new Date(this.testStartDate).getDay();
        dayOfWeek = (startDayOfWeek + (day - 1)) % 7;
      } else {
        dayOfWeek = (day - 1) % 7;
      }

      // If this is Sunday and not the first day, increment week
      if (dayOfWeek === 0 && index > 0) {
        currentWeek++;
      }

      // Store the mapping
      this.dayToWeekMap[day] = currentWeek;

      if (!this.weeklyTotals[currentWeek]) {
        this.weeklyTotals[currentWeek] = {};
      }

      const dayData = this.dailyData[day];
      dayData.tranches.forEach(tranche => {
        Object.keys(tranche.apiCalls).forEach(apiName => {
          const calls = tranche.apiCalls[apiName];

          // Add to weekly total
          if (!this.weeklyTotals[currentWeek][apiName]) {
            this.weeklyTotals[currentWeek][apiName] = 0;
          }
          this.weeklyTotals[currentWeek][apiName] += calls;

          // Add to monthly total
          if (!this.monthlyTotals[apiName]) {
            this.monthlyTotals[apiName] = 0;
          }
          this.monthlyTotals[apiName] += calls;
        });
      });
    });
  }

  /**
   * Format time in milliseconds to readable format
   */
  formatTime(ms) {
    if (ms < 1000) return `${ms}ms`;
    if (ms < 60000) return `${(ms / 1000).toFixed(2)}s`;
    return `${(ms / 60000).toFixed(2)}m`;
  }

  /**
   * Generate the report text
   */
  generateReport() {
    let report = [];
    
    report.push('═══════════════════════════════════════════════════════════════════════════════');
    report.push('                    TEST WORKER ACTIVITY REPORT');
    report.push('═══════════════════════════════════════════════════════════════════════════════');
    report.push('');
    report.push(`Generated: ${new Date().toISOString()}`);
    report.push(`Log Files Analyzed: ${this.logFiles.length}`);
    if (this.logFiles.length <= 5) {
      this.logFiles.forEach(file => report.push(`  - ${path.basename(file)}`));
    } else {
      report.push(`  - ${path.basename(this.logFiles[0])} ... ${path.basename(this.logFiles[this.logFiles.length - 1])}`);
    }
    report.push('');
    report.push('───────────────────────────────────────────────────────────────────────────────');
    report.push('');

    const sortedDays = Object.keys(this.dailyData).map(Number).sort((a, b) => a - b);
    
    // Daily breakdown
    sortedDays.forEach((day) => {
      // Use the pre-calculated week mapping based on actual day-of-week
      const weekNumber = this.dayToWeekMap[day] || Math.ceil(day / 7);
      
      // Calculate actual day of week from test start date
      let dayOfWeek;
      const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
      
      if (this.testStartDate) {
        // Calculate actual day of week based on test start date
        const startDayOfWeek = new Date(this.testStartDate).getDay();
        dayOfWeek = (startDayOfWeek + (day - 1)) % 7;
      } else {
        // Fallback to old logic if no test start date found
        dayOfWeek = (day - 1) % 7;
      }
      
      report.push('');
      report.push('═══════════════════════════════════════════════════════════════════════════════');
      report.push(`  DAY ${day} - Week ${weekNumber} - ${dayNames[dayOfWeek]}`);
      report.push('═══════════════════════════════════════════════════════════════════════════════');
      report.push('');

      const dayData = this.dailyData[day];
      const dailyApiTotals = {};

      if (dayData.tranches.length === 0) {
        report.push('  No tranches executed on this day.');
      } else {
        dayData.tranches.forEach((tranche) => {
          report.push(`  ┌─ TRANCHE ${tranche.number} ─────────────────────────────────────────────────`);
          report.push(`  │`);
          
          if (tranche.tasks.length === 0) {
            report.push(`  │  No tasks executed in this tranche`);
          } else {
            tranche.tasks.forEach((task, taskIndex) => {
              report.push(`  │  Task ${taskIndex + 1}: ${task.name}`);
              
              if (task.apis.length > 0) {
                task.apis.forEach(api => {
                  report.push(`  │    ├─ API: ${api.name} (${api.calls} call${api.calls !== 1 ? 's' : ''})`);
                });
              } else {
                report.push(`  │    └─ No API calls`);
              }
              report.push(`  │`);
            });
          }

          // Tranche API summary
          if (Object.keys(tranche.apiCalls).length > 0) {
            report.push(`  │  Tranche API Summary:`);
            Object.keys(tranche.apiCalls).sort().forEach(apiName => {
              const calls = tranche.apiCalls[apiName];
              report.push(`  │    • ${apiName}: ${calls} call${calls !== 1 ? 's' : ''}`);
              
              // Add to daily totals
              if (!dailyApiTotals[apiName]) {
                dailyApiTotals[apiName] = 0;
              }
              dailyApiTotals[apiName] += calls;
            });
            report.push(`  │`);
          }

          // Show retry statistics if present
          if (tranche.retries && Object.keys(tranche.retries).length > 0) {
            report.push(`  │`);
            report.push(`  │  Retry Statistics:`);
            Object.keys(tranche.retries).sort().forEach(apiName => {
              const retryInfo = tranche.retries[apiName];
              if (retryInfo.attempts > 0) {
                report.push(`  │    • ${apiName}: ${retryInfo.attempts} retry attempt${retryInfo.attempts !== 1 ? 's' : ''} (${retryInfo.successes} succeeded, ${retryInfo.failures} failed)`);
              }
            });
          }

          report.push(`  │  Wait Time (Tranche): ${this.formatTime(tranche.totalWaitTime)}`);
          if (tranche.waitBetweenTranches > 0) {
            report.push(`  │  Wait Time (Between Tranches): ${this.formatTime(tranche.waitBetweenTranches)}`);
          }
          report.push(`  └────────────────────────────────────────────────────────────────────────`);
          report.push('');
        });
      }

      // Daily API totals
      if (Object.keys(dailyApiTotals).length > 0) {
        report.push('  Daily API Totals (Successful Calls Only):');
        Object.keys(dailyApiTotals).sort().forEach(apiName => {
          const calls = dailyApiTotals[apiName];
          report.push(`    • ${apiName}: ${calls} call${calls !== 1 ? 's' : ''}`);
        });
      }

      // Daily retry summary
      if (this.retryStats[day] && this.retryStats[day].attempts > 0) {
        report.push('');
        report.push('  Daily Retry Summary:');
        report.push(`    • Total Retry Attempts: ${this.retryStats[day].attempts}`);
        report.push(`    • Successful Retries: ${this.retryStats[day].successes}`);
        report.push(`    • Failed Retries: ${this.retryStats[day].failures}`);
      }

      // Weekly summary at end of each week
      if (dayOfWeek === 6 || day === sortedDays[sortedDays.length - 1]) {
        report.push('');
        report.push('  ╔═══════════════════════════════════════════════════════════════════════════╗');
        report.push(`  ║  WEEK ${weekNumber} SUMMARY                                                      ║`);
        report.push('  ╚═══════════════════════════════════════════════════════════════════════════╝');
        report.push('');
        
        if (this.weeklyTotals[weekNumber] && Object.keys(this.weeklyTotals[weekNumber]).length > 0) {
          report.push('  Total Successful API Calls for the Week:');
          report.push('');
          
          // Group by endpoint type
          const endpoints = {};
          Object.keys(this.weeklyTotals[weekNumber]).sort().forEach(apiName => {
            const calls = this.weeklyTotals[weekNumber][apiName];
            
            // Categorize endpoints
            if (apiName.includes('SEARCH')) {
              if (!endpoints.search) endpoints.search = [];
              endpoints.search.push({ name: apiName, calls });
            } else if (apiName.includes('INVITE') || apiName.includes('SEND_INVITE')) {
              if (!endpoints.invites) endpoints.invites = [];
              endpoints.invites.push({ name: apiName, calls });
            } else if (apiName.includes('POST')) {
              if (!endpoints.posts) endpoints.posts = [];
              endpoints.posts.push({ name: apiName, calls });
            } else {
              if (!endpoints.other) endpoints.other = [];
              endpoints.other.push({ name: apiName, calls });
            }
          });
          
          // Display by category
          if (endpoints.search) {
            report.push('  Search Endpoints:');
            endpoints.search.forEach(api => {
              report.push(`    • ${api.name}: ${api.calls} call${api.calls !== 1 ? 's' : ''}`);
            });
            report.push('');
          }
          
          if (endpoints.invites) {
            report.push('  Invitation Endpoints:');
            endpoints.invites.forEach(api => {
              report.push(`    • ${api.name}: ${api.calls} call${api.calls !== 1 ? 's' : ''}`);
            });
            report.push('');
          }
          
          if (endpoints.posts) {
            report.push('  Post Creation Endpoints:');
            endpoints.posts.forEach(api => {
              report.push(`    • ${api.name}: ${api.calls} call${api.calls !== 1 ? 's' : ''}`);
            });
            report.push('');
          }
          
          if (endpoints.other) {
            report.push('  Other Endpoints:');
            endpoints.other.forEach(api => {
              report.push(`    • ${api.name}: ${api.calls} call${api.calls !== 1 ? 's' : ''}`);
            });
            report.push('');
          }
          
          // Total for week
          const weekTotal = Object.values(this.weeklyTotals[weekNumber]).reduce((sum, calls) => sum + calls, 0);
          report.push(`  Total Calls This Week: ${weekTotal}`);
        } else {
          report.push('  No API calls recorded for this week.');
        }
        report.push('');
      }
    });

    // Monthly summary
    report.push('');
    report.push('═══════════════════════════════════════════════════════════════════════════════');
    report.push('                        MONTHLY SUMMARY');
    report.push('═══════════════════════════════════════════════════════════════════════════════');
    report.push('');
    
    if (Object.keys(this.monthlyTotals).length > 0) {
      report.push('Total API Calls for the Entire Test Period:');
      report.push('');
      Object.keys(this.monthlyTotals).sort().forEach(apiName => {
        const calls = this.monthlyTotals[apiName];
        report.push(`  • ${apiName}: ${calls.toLocaleString()} call${calls !== 1 ? 's' : ''}`);
      });
    } else {
      report.push('No API calls recorded for the test period.');
    }

    report.push('');
    report.push('═══════════════════════════════════════════════════════════════════════════════');
    report.push('                         END OF REPORT');
    report.push('═══════════════════════════════════════════════════════════════════════════════');

    return report.join('\n');
  }

  /**
   * Write report to file
   */
  writeReport() {
    try {
      this.parseLogFile();
      const reportContent = this.generateReport();
      
      // Ensure output directory exists
      const outputDir = path.dirname(this.outputPath);
      if (!fs.existsSync(outputDir)) {
        fs.mkdirSync(outputDir, { recursive: true });
      }

      fs.writeFileSync(this.outputPath, reportContent, 'utf-8');
      if (this.logger) {
        this.logger.info(`Report generated successfully: ${this.outputPath}`);
        this.logger.info(`Report size: ${reportContent.length} characters`);
      }
      return this.outputPath;
    } catch (error) {
      if (this.logger) {
        this.logger.error('Error generating report:', error);
      }
      throw error;
    }
  }
}

/**
 * Main function to generate report
 */
function generateTestReport(logFilePath, outputPath, logger = null) {
  const generator = new TestReportGenerator(logFilePath, outputPath, logger);
  return generator.writeReport();
}

// Export for use in other modules
module.exports = {
  TestReportGenerator,
  generateTestReport
};

// CLI usage
if (require.main === module) {
  const args = process.argv.slice(2);
  
  if (args.length === 0) {
    console.log('Usage: node generate-test-report.js <log-file-path> [output-path]');
    console.log('');
    console.log('Example:');
    console.log('  node generate-test-report.js ../testLogs/combined-2025-12-03.log');
    console.log('  node generate-test-report.js ../testLogs/combined-2025-12-03.log ./my-report.txt');
    process.exit(1);
  }

  const logFilePath = args[0];
  const outputPath = args[1];

  if (!fs.existsSync(logFilePath)) {
    console.error(`❌ Log file not found: ${logFilePath}`);
    process.exit(1);
  }

  try {
    generateTestReport(logFilePath, outputPath);
  } catch (error) {
    console.error('Failed to generate report:', error.message);
    process.exit(1);
  }
}
