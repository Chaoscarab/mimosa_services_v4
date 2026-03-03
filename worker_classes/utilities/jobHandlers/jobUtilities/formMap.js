const formMap = (form, apiType = 'classic') => {

    if(form === null || typeof form !== 'object'){
        return {success: false, message: 'Invalid form data', mappedForm: null};
    }

    // Fields that exist in Classic API (LinkedIn Classic - People)
    const classicApiFields = [
        'keywords', 'industry', 'location', 'profile_language', 'network_distance',
        'company', 'past_company', 'school', 'service', 'connections_of', 
        'followers_of', 'open_to', 'advanced_keywords'
    ];

    // Fields that need ID extraction from objects
    let idFields = ['industry', 'location', 'profile_language', 'company', 'past_company', 'school', 'service', 'connection_of', 'followers_of', 
                    'company_location', 'function', 'role', 'seniority', 'past_role', 'account_lists', 'lead_lists'];
    
    // Fields to exclude (database metadata, not LinkedIn search parameters)
    let excludeFields = ['id', 'mediaAccountId', 'name', 'createdAt', 'updatedAt', 'formState', 'cursor'];
    
    // Create clean form object
    let cleanForm = {};
    
    for(let k in form){
        // Skip excluded fields
        if(excludeFields.includes(k)){
            continue;
        }
        
        // Skip fields not supported by Classic API
        if(apiType === 'classic' && !classicApiFields.includes(k)){
            continue;
        }
        
        let value = form[k];
        
        // Skip null, undefined, empty strings, empty arrays, and false booleans
        // Classic API only wants true boolean values or omit the field
        if(value === null || value === undefined || value === '' || 
           (Array.isArray(value) && value.length === 0) || 
           (typeof value === 'boolean' && value === false)){
            continue;
        }
        
        // Skip objects with empty include/exclude arrays (common in Sales Navigator forms)
        if(value && typeof value === 'object' && !Array.isArray(value)){
            if(value.hasOwnProperty('include') || value.hasOwnProperty('exclude')){
                const hasIncludeValues = Array.isArray(value.include) && value.include.length > 0;
                const hasExcludeValues = Array.isArray(value.exclude) && value.exclude.length > 0;
                if(!hasIncludeValues && !hasExcludeValues){
                    // Both include and exclude are empty - skip this field entirely
                    continue;
                }
            }
        }
        
        // Check if the key (field name) is in idFields, not the value
        if(idFields.includes(k)){
            try {
                // If value is already parsed (array), use it; if string, parse it
                let valueArr = typeof value === 'string' ? JSON.parse(value) : value;
                
                // Handle Sales Navigator format {include: [], exclude: []} for Classic API
                // Classic API only supports simple arrays, so use 'include' values only
                if(valueArr && typeof valueArr === 'object' && !Array.isArray(valueArr)){
                    if(Array.isArray(valueArr.include) && valueArr.include.length > 0){
                        valueArr = valueArr.include;
                    } else {
                        // No include values, skip this field
                        continue;
                    }
                }
                
                if(Array.isArray(valueArr) && valueArr.length > 0){
                    let newValue = valueArr.map(item => {
                        let id = item.id || item;
                        // Convert to string - Unipile API expects string IDs like "4", not numbers like 4
                        return String(id);
                    });
                    cleanForm[k] = newValue;
                }
            } catch (error) {
                // If parsing fails, log and skip this field
                console.warn(`Failed to parse ${k}:`, error);
                continue;
            }
        } else {
            // Handle other fields with include/exclude structure (for Classic API compatibility)
            if(value && typeof value === 'object' && !Array.isArray(value) && 
               (value.hasOwnProperty('include') || value.hasOwnProperty('exclude'))){
                // For Classic API, only use 'include' arrays
                if(Array.isArray(value.include) && value.include.length > 0){
                    cleanForm[k] = value.include;
                }
                // Skip fields with no include values (Classic API doesn't support exclude-only)
            } else {
                // Copy non-ID fields as is (already checked for empty values above)
                cleanForm[k] = value;
            }
        }
    }
    
    return {success: true, message: 'Form mapped successfully', mappedForm: cleanForm};
}

module.exports = { formMap };