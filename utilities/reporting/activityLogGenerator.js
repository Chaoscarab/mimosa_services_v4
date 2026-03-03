const fs = require('fs');
const path = require('path');

//{api: string, day: int, newWeek: boolean}
//json file: {week1: {days: [{daycount: int, day: 'string', api1: int, api2: int}], week: {api1: int, api2: int}}}
function updateDataFile(newObject, filePath) {
    const defaultFilePath = path.join(__dirname, '../../testLogs/activity-report.json');
    const actualFilePath = filePath || defaultFilePath;
    let data = {}
    // Check if file exists, if not create it with empty array
    if (!fs.existsSync(actualFilePath)) {
        fs.writeFileSync(actualFilePath, JSON.stringify({}), 'utf-8');
    }
    
    // Read file and ensure it has an array
    try {
        const fileContent = fs.readFileSync(actualFilePath, 'utf-8');
        const parsed = JSON.parse(fileContent);
        
        // If parsed content is not an array, create empty array
        if (typeof parsed !== 'object') {
            data = {};
        } else {
            data = parsed;
        }
    } catch (error) {
        // If file is empty or invalid JSON, start with empty array
        data = {};
    }

    let x = 0;
    let object = {};
    if(newObject.newWeek || Object.keys(data).length === 0){
        //start new week
        while(data[`week${x+1}`] !== undefined){
        x++;
        }
        //add new week object with 
        object[`week${x+1}`] = {days: [{}], week: {}};
    } else{
        //continue current week
        x = Object.keys(data).length - 1;
    }

    



    // 

    
    // Write updated data back to file
    fs.writeFileSync(actualFilePath, JSON.stringify(data, null, 2), 'utf-8');
}

module.exports = { updateDataFile };

