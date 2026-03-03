const fs = require('fs');
const path = require('path');

//{api: string, day: int, newWeek: boolean}
//json file: {
// week1: {
//          days: [
//                      {daycount: int, day: 'string', api1: int, api2: int}
//                  ], 
//          week: {
//                  api1: int,
//                  api2: int
//                  }
//          }
// week2: {
//          days: [...],
//          week: {...}
//          }
//      }
//
// newObject = {api: 'api1', date: 'string", day: 1, newWeek: true, message: "string"}
function testReport(newObject) {
    let filePath = path.join(__dirname, '../../testLogs/testReport.json')
    let data = {}
    
    // Check if file exists, if not create it with empty object
    if (!fs.existsSync(filePath)) {
        fs.writeFileSync(filePath, JSON.stringify({}), 'utf-8');
    }
    
    // Read file and ensure it has an object
    try {
        const fileContent = fs.readFileSync(filePath, 'utf-8');
        const parsed = JSON.parse(fileContent);
        
        // If parsed content is not an object, create empty object
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
            data = {};
        } else {
            data = parsed;
        }
    } catch (error) {
        // If file is empty or invalid JSON, start with empty object
        data = {};
    }

    // Get current week count
    const weekCount = Object.keys(data).length;
    let currentWeekNumber;
    
    // Check if we need to start a new week
    // Only create a new week if:
    // 1. It's the first week (weekCount === 0), OR
    // 2. newWeek is true AND current week already has entries for days other than Sunday
    let shouldCreateNewWeek = false;
    
    if (weekCount === 0) {
        shouldCreateNewWeek = true;
        currentWeekNumber = 1;
    } else if (newObject.newWeek) {
        // Check if current week has any non-Sunday entries
        const currentWeekKey = `week${weekCount}`;
        const currentWeek = data[currentWeekKey];
        const hasNonSundayEntries = currentWeek.days.some(d => d.day !== 0);
        
        if (hasNonSundayEntries) {
            shouldCreateNewWeek = true;
            currentWeekNumber = weekCount + 1;
        } else {
            // Already in a new week (only Sunday entries so far)
            currentWeekNumber = weekCount;
        }
    } else {
        // Continue current week
        currentWeekNumber = weekCount;
    }
    
    if (shouldCreateNewWeek) {
        // If there's a previous week, calculate its summary
        if (weekCount > 0) {
            const lastWeekKey = `week${weekCount}`;
            const lastWeek = data[lastWeekKey];
            let weekSummary = {};
            
            // Summarize all days in the last week
            for (let day of lastWeek.days) {
                const dayKeys = Object.keys(day);
                for (let key of dayKeys) {
                    // Skip non-API fields
                    if (!['daycount', 'day', 'message', 'newWeek', 'date'].includes(key)) {
                        if (key in weekSummary) {
                            weekSummary[key] += day[key];
                        } else {
                            weekSummary[key] = day[key];
                        }
                    }
                }
            }
            
            // Update last week's summary
            data[lastWeekKey].week = weekSummary;
        }
        
        // Create new week object
        const newWeekKey = `week${currentWeekNumber}`;
        data[newWeekKey] = { days: [], week: {} };
    }
    
    // Add or update day entry
    const currentWeekKey = `week${currentWeekNumber}`;
    let currentDays = data[currentWeekKey].days;

    // Check if day entry for the current day already exists
    let dayEntry = currentDays.find(dayObj => dayObj.day === newObject.day);
    
    if (!dayEntry) {
        // Create new day entry
        let dayCount = currentDays.length + 1;
        dayEntry = { 
            day: newObject.day, 
            daycount: dayCount,
            message: newObject.message || ''
        };
        dayEntry[newObject.api] = 1;
        currentDays.push(dayEntry);
    } else {
        // Increment API count for existing day entry
        if (dayEntry[newObject.api] === undefined) {
            dayEntry[newObject.api] = 1;
        } else {
            dayEntry[newObject.api] += 1;
        }
        // Update message if provided
        if (newObject.message) {
            dayEntry.message = newObject.message;
        }
    }
    
    // Write updated data back to file
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8');
}

module.exports = { testReport };

