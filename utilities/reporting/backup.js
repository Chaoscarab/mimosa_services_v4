const fs = require('fs');
const path = require('path');


function updateDataFile(newObject, filePath) {
    let data = [];
    
    // Check if file exists, if not create it with empty array
    if (!fs.existsSync(filePath)) {
        fs.writeFileSync(filePath, JSON.stringify([]), 'utf-8');
    }
    
    // Read file and ensure it has an array
    try {
        const fileContent = fs.readFileSync(filePath, 'utf-8');
        const parsed = JSON.parse(fileContent);
        
        // If parsed content is not an array, create empty array
        if (!Array.isArray(parsed)) {
            data = [];
        } else {
            data = parsed;
        }
    } catch (error) {
        // If file is empty or invalid JSON, start with empty array
        data = [];
    }
    
    // Check if array has objects

    // content should be []
    if (data.length === 0) {
        // No objects in array, add the new object
        data.push(newObject);
    } else {
        // Get the last object in the array
        const lastObject = data[data.length - 1];
        
        // Check if new object has a day key and if it's newer than the last object's day
        if (newObject.day !== undefined && lastObject.day !== undefined && newObject.day === lastObject.day) {
            // Same day - increment matching keys in the last object
            const updatedObject = { ...lastObject };
            
            for (const key in newObject) {
                if (key !== 'day' && typeof newObject[key] === 'number' && typeof lastObject[key] === 'number') {
                    // Increment the value for matching numeric keys
                    updatedObject[key] = lastObject[key] + newObject[key];
                } else if (!(key in lastObject)) {
                    // Add new keys that don't exist in lastObject
                    updatedObject[key] = newObject[key];
                }
            }
            
            // Replace the last object with the updated one
            data[data.length - 1] = updatedObject;
        } else {
            // Different day or no day key - append the new object
            data.push(newObject);
        }
    }
    
    // Write updated data back to file
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf-8');
}

module.exports = { updateDataFile };