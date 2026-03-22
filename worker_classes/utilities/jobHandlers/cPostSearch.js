const { remainingCheck } = require('./jobUtilities/remainingCheck');
const { performClassicPostSearch } = require('../fetch_requests/performClassicPostSearch');

/**
 * Performs a classic LinkedIn post search via Unipile API
 * @param {Object} data - Search parameters
 * @param {Object} data.searchParams - The search criteria from the form
 * @param {string} data.mediaAccountId - The media account ID
 * @param {string} data.userId - The user ID
 * @returns {Object} Search results with items and cursor for pagination
 */
async function cPostSearch(data) {
    const { searchParams, mediaAccountId } = data;
    let apiParams = null;

    try {
        await new Promise(resolve => setTimeout(resolve, 1000));

        apiParams = await this.getApiMethod('LINKEDIN_CLASSIC_PEOPLE_SEARCH');
        const apiCheck = remainingCheck(apiParams);

        if (!apiCheck.canCall) {
            throw new Error('API limits exceeded for classic post search');
        }

        this.logger.info('Calling Classic Post Search API', {
            searchName: searchParams.name || 'unnamed',
            providerId: this.id,
            mediaAccountId,
            hasKeywords: !!searchParams.keywords,
            hasSortBy: !!searchParams.sort_by,
            hasDatePosted: !!searchParams.date_posted,
            hasContentType: !!searchParams.content_type
        });

        this.sendNotification(`Searching for posts using "${searchParams.name || 'search'}"`);
        const searchResult = await performClassicPostSearch(
            this.id,
            this.logger,
            searchParams,
            searchParams.cursor
        );

        this.logger.info('Classic Post Search API response received', {
            hasError: !!searchResult.error,
            hasResponse: !!searchResult.response
        });

        if (searchResult.response) {
            this.logger.info('Classic Post Search Response Debug', {
                responseKeys: Object.keys(searchResult.response || {}),
                hasItems: !!searchResult.response.items,
                itemsLength: searchResult.response.items?.length || 0,
                hasCursor: !!searchResult.response.cursor
            });
        }

        if (searchResult.error) {
            throw new Error(`Error performing classic post search: ${searchResult.error.message || searchResult.error}`);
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

            this.logger.info('Classic Post Search Results', {
                resultCount: result.count,
                hasCursor: !!result.cursor
            });

            return result;
        } else {
            this.logger.warn('No classic post search results found');
            return {
                results: [],
                cursor: null,
                count: 0
            };
        }

    } catch (error) {
        this.logger.error('Classic post search error:', {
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

module.exports = { cPostSearch };
