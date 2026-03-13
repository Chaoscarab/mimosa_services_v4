/**
 * Content Coach LLM Module Index
 * 
 * Central export for all LLM prompt wrapper functions.
 * Each module handles a specific stage of the engagement pipeline.
 */

const { analyzeProfile } = require('./profileAnalyzer');
const { recommendSearch } = require('./searchRecommender');
const { filterProfiles } = require('./profileFilter');
const { analyzePosts } = require('./postAnalyzer');
const { generateEngagementComment } = require('./commentGenerator');
const { analyzeSentiment } = require('./sentimentAnalyzer');
const { generateConversationMessage, generateInteractionSummary } = require('./conversationManager');

module.exports = {
    analyzeProfile,
    recommendSearch,
    filterProfiles,
    analyzePosts,
    generateEngagementComment,
    analyzeSentiment,
    generateConversationMessage,
    generateInteractionSummary
};
