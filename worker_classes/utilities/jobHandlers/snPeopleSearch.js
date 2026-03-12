const { remainingCheck } = require('./jobUtilities/remainingCheck');
const { performLinkedinSearch } = require('../fetch_requests/performSNLinkedinSearch');
const { getUnipileAccount } = require('../fetch_requests/getUnipileAccount');

/**
 * Performs a comprehensive LinkedIn people search using Sales Navigator
 * @param {Object} data - Search parameters
 * @param {Object} data.searchParams - The search criteria (transformed from frontend)
 * @param {string} data.mediaAccountId - The media account ID
 * @param {string} data.userId - The user ID
 * @returns {Object} Search results with items and cursor for pagination
 */
async function snPeopleSearch(data) {
    const { searchParams, mediaAccountId } = data;
    let apiParams = null;
    
    try {
        // Wait 1 second to avoid rate limits
        await new Promise(resolve => setTimeout(resolve, 1000));
        
        // Check if account has Sales Navigator subscription
        const unipileAccount = await getUnipileAccount(this.id, this.logger);
        if (unipileAccount.error || !unipileAccount.response) {
            throw new Error('Failed to retrieve account information: ' + (unipileAccount.error?.message || 'Unknown error'));
        }
        
        const hasSalesNavigator = unipileAccount.response.connection_params?.im?.premiumFeatures?.includes('sales_navigator') ?? false;
        
        if (!hasSalesNavigator) {
            this.logger.error('Account does not have Sales Navigator subscription', {
                accountId: this.id,
                mediaAccountId,
                premiumFeatures: unipileAccount.response.connection_params?.im?.premiumFeatures || []
            });
            throw new Error('Sales Navigator subscription required. This LinkedIn account does not have access to Sales Navigator search.');
        }
        
        this.logger.info('Sales Navigator subscription confirmed', {
            accountId: this.id,
            premiumFeatures: unipileAccount.response.connection_params?.im?.premiumFeatures || []
        });
        
        // Get API limits using the correct label for Sales Navigator People Search
        apiParams = await this.getApiMethod('LINKEDIN_SALES_NAVIGATOR_SEARCH');
        const apiCheck = remainingCheck(apiParams);

        if (!apiCheck.canCall) {
            throw new Error('API limits exceeded');
        }

        this.logger.info('Calling LinkedIn People Search API', {
            searchName: searchParams.name || 'unnamed',
            providerId: this.id,
            mediaAccountId,
            hasLocationFilter: !!searchParams.location,
            hasCompanyFilter: !!searchParams.company,
            hasKeywords: !!searchParams.keywords
        });
        
        // Use this.id (providerId) for Unipile API, not mediaAccountId (database CUID)
        // The performLinkedinSearch expects: (account_id, logger, form, cursor)
        this.sendNotification(`Searching for accounts using "${searchParams.name || 'search'}"`);
        const searchResult = await performLinkedinSearch(
            this.id,           // account_id (providerId for Unipile)
            this.logger,       // logger
            searchParams,      // form (search parameters)
            searchParams.cursor // cursor for pagination
        );

        this.logger.info('LinkedIn People Search API response received', {
            hasError: !!searchResult.error,
            hasResponse: !!searchResult.response,
            errorDetails: searchResult.error
        });

        // Debug the response
        if (searchResult.response) {
            this.logger.info('LinkedIn People Search Response Debug', {
                responseKeys: Object.keys(searchResult.response || {}),
                hasItems: !!searchResult.response.items,
                itemsLength: searchResult.response.items?.length || 0,
                hasCursor: !!searchResult.response.cursor,
                cursor: searchResult.response.cursor || null
            });
        }

        if (searchResult.error) {
            throw new Error(`Error performing LinkedIn people search: ${searchResult.error.message}`);
        }
        
        // Update API call counts
        const calls_made_day = apiParams.calls_made_day + 1;
        const calls_made_week = apiParams.calls_made_week + 1;
        const calls_made_month = apiParams.calls_made_month + 1;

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

        // Return the results in the expected format
        // The Sales Navigator API returns items with profile data and a cursor for pagination
        if (searchResult.response) {
            const result = {
                results: searchResult.response.items || [],
                cursor: searchResult.response.cursor || null,
                count: searchResult.response.items?.length || 0
            };
            
            this.logger.info('LinkedIn People Search Results', {
                resultCount: result.count,
                hasCursor: !!result.cursor,
                hasMoreResults: !!result.cursor
            });
            
            return result;
        } else {
            this.logger.warn('No LinkedIn people search results found');
            return {
                results: [],
                cursor: null,
                count: 0
            };
        }
       
    } catch (error) {
        this.logger.error('LinkedIn people search error:', {
            message: error.message,
            stack: error.stack,
            searchName: searchParams?.name || 'unnamed',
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

module.exports = { snPeopleSearch };
