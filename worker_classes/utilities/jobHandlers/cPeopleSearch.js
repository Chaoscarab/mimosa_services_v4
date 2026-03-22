const { remainingCheck } = require('./jobUtilities/remainingCheck');
const { performLinkedinSearch } = require('../fetch_requests/performLinkedinSearch');

/**
 * Performs a classic LinkedIn people search via Unipile API
 * @param {Object} data - Search parameters
 * @param {Object} data.searchParams - The search criteria from the form
 * @param {string} data.mediaAccountId - The media account ID
 * @param {string} data.userId - The user ID
 * @returns {Object} Search results with items and cursor for pagination
 */
async function cPeopleSearch(data) {
    const { searchParams, mediaAccountId } = data;
    let apiParams = null;

    try {
        await new Promise(resolve => setTimeout(resolve, 1000));

        apiParams = await this.getApiMethod('LINKEDIN_CLASSIC_PEOPLE_SEARCH');
        const apiCheck = remainingCheck(apiParams);

        if (!apiCheck.canCall) {
            throw new Error('API limits exceeded for classic people search');
        }

        this.logger.info('Calling Classic People Search API', {
            searchName: searchParams.name || 'unnamed',
            providerId: this.id,
            mediaAccountId,
            hasKeywords: !!searchParams.keywords,
            hasFirstName: !!searchParams.first_name,
            hasLastName: !!searchParams.last_name,
            hasCompany: !!searchParams.company
        });

        this.sendNotification(`Searching for people using "${searchParams.name || 'search'}"`);
        const searchResult = await performLinkedinSearch(
            this.id,
            this.logger,
            searchParams,
            searchParams.cursor
        );

        this.logger.info('Classic People Search API response received', {
            hasError: !!searchResult.error,
            hasResponse: !!searchResult.response
        });

        if (searchResult.response) {
            this.logger.info('Classic People Search Response Debug', {
                responseKeys: Object.keys(searchResult.response || {}),
                hasItems: !!searchResult.response.items,
                itemsLength: searchResult.response.items?.length || 0,
                hasCursor: !!searchResult.response.cursor
            });
        }

        if (searchResult.error) {
            throw new Error(`Error performing classic people search: ${searchResult.error.message || searchResult.error}`);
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

        if (searchResult.response) {
            const result = {
                results: searchResult.response.items || [],
                cursor: searchResult.response.cursor || null,
                count: searchResult.response.items?.length || 0
            };

            this.logger.info('Classic People Search Results', {
                resultCount: result.count,
                hasCursor: !!result.cursor
            });

            return result;
        } else {
            this.logger.warn('No classic people search results found');
            return {
                results: [],
                cursor: null,
                count: 0
            };
        }

    } catch (error) {
        this.logger.error('Classic people search error:', {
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

module.exports = { cPeopleSearch };
