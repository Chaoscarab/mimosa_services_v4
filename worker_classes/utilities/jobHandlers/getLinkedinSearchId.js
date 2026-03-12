let {remainingCheck} = require('./jobUtilities/remainingCheck');
let {retrieveLinkedInSearchParameters} = require('../fetch_requests/retrieveLinkedinSearchParameters');

async function getLinkedinSearchId (data) {
    
    //logic to get linkedin search id based on type
    const { parameterType, keyword, limit, mediaAccountId } = data;
    let apiParams = null; // Declare outside try block to avoid reference errors
    
    try{
        //wait for 1 second to avoid rate limits
        await new Promise(resolve => setTimeout(resolve, 1000));
        
        // Get API limits using the correct label
        apiParams = await this.getApiMethod('LINKEDIN_GET-SEARCH-PARAMS');
        let apiCheck = remainingCheck(apiParams);

        if(!apiCheck.canCall){
            throw new Error('API limits exceeded');
        }

        // Call the LinkedIn API with correct parameter order
        // Convert parameterType to uppercase as required by LinkedIn API
        const normalizedParameterType = parameterType.toUpperCase();
        
        this.logger.info('Calling LinkedIn API', {
            keyword,
            parameterType: normalizedParameterType,
            originalParameterType: parameterType,
            providerId: this.id,
            mediaAccountId,
            limit
        });
        
        // Use this.id (providerId) for Unipile API, not mediaAccountId (database CUID)
        this.sendNotification(`Looking up ${normalizedParameterType.toLowerCase()} parameters for "${keyword}"`);
        const searchParams = await retrieveLinkedInSearchParameters(keyword, normalizedParameterType, this.id, { limit });

        this.logger.info('LinkedIn API response received', {
            hasError: !!searchParams.error,
            hasResponse: !!searchParams.response,
            errorDetails: searchParams.error
        });

        // Debug the response transformation process
        if (searchParams.response) {
            this.logger.info('LinkedIn Search Response Debug', {
                fullResponse: JSON.stringify(searchParams.response, null, 2),
                responseKeys: Object.keys(searchParams.response || {}),
                hasItems: !!searchParams.response.items,
                itemsLength: searchParams.response.items?.length || 0,
                firstItemRaw: searchParams.response.items?.[0] ? JSON.stringify(searchParams.response.items[0], null, 2) : 'no_items'
            });
        }

        if(searchParams.error){
            throw new Error(`Error retrieving LinkedIn search ID: ${searchParams.error.message}`);
        }
        
        // Update API call counts
        let calls_made_day = apiParams.calls_made_day + 1;
        let calls_made_week = apiParams.calls_made_week + 1;
        let calls_made_month = apiParams.calls_made_month + 1;

        await this.sqlite.helpers.updateApiLimit(
            apiParams.id, 
            apiParams.limit_day, 
            apiParams.limit_week,
            apiParams.limit_month,
            apiParams.limit_set_day,
            apiParams.limit_set_week,
            apiParams.limit_set_month,
            apiParams.delay_min,
            apiParams.delay_max,
            apiParams.priority,
            apiParams.week_constraint,
            apiParams.day_constraint,
            apiParams.active,
            calls_made_day, 
            calls_made_week,
            calls_made_month
        );

        // Return the results in the expected format for the frontend
        if (searchParams.response && searchParams.response.items) {
            const transformedResults = searchParams.response.items.map(item => ({
                title: item.object?.name || item.title || item.name || 'Unknown',
                id: item.object?.id || item.id || String(Math.random())
            }));
            
            this.logger.info('Transformed LinkedIn Results Debug', {
                originalItemsLength: searchParams.response.items.length,
                transformedResultsLength: transformedResults.length,
                transformedResults: JSON.stringify(transformedResults, null, 2),
                sampleOriginalItem: searchParams.response.items[0] ? JSON.stringify(searchParams.response.items[0], null, 2) : 'no_items',
                sampleTransformedItem: transformedResults[0] ? JSON.stringify(transformedResults[0], null, 2) : 'no_results'
            });
            
            return transformedResults;
        } else {
            this.logger.warn('No LinkedIn search results found', {
                hasResponse: !!searchParams.response,
                hasItems: !!searchParams.response?.items,
                responseStructure: searchParams.response ? Object.keys(searchParams.response) : []
            });
            return [];
        }
       
    } catch (error) {
        this.logger.error('LinkedIn search error:', {
            message: error.message,
            stack: error.stack,
            data: data,
            apiParams: apiParams ? {
                id: apiParams.id,
                calls_made_day: apiParams.calls_made_day,
                calls_made_week: apiParams.calls_made_week,
                limit_day: apiParams.limit_day,
                limit_week: apiParams.limit_week
            } : 'not_loaded'
        });
        throw error;
    }
}

module.exports = {getLinkedinSearchId}