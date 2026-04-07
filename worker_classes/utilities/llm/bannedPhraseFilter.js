/**
 * Banned Phrase Filter — programmatic post-generation check.
 *
 * LLMs can ignore prompt-level "don't use X" instructions because
 * seeing the phrase in context actually primes the model to produce it.
 * This module catches violations AFTER generation and triggers a retry
 * with targeted feedback, which is far more reliable.
 *
 * Three gates:
 *  1. Banned phrase scan (regex + literal matching)
 *  2. Author name gate (rejects comments that address the author by name)
 *  3. LLM self-review (a cheap second call that judges the comment against the rules)
 */

const BANNED_PHRASES = [
    // AI-tell clichés
    'spot on',
    'hits hard',
    'fascinating',
    'what strikes me',
    'caught my eye',
    'catches my attention',
    'what really catches',
    'the real question is',
    'the real insight',
    'the real takeaway',
    "i've seen this pattern",
    "i've seen this same pattern",
    'this resonates',
    'resonate',
    'love this take',
    "couldn't agree more",
    'i completely agree',
    'tells the real story',
    'hiding in plain sight',
    'speaks volumes',
    'drives the point home',
    'makes total sense',
    'cracked something',
    // consultant-speak
    'from an operations standpoint',
    'from a .+ standpoint',
    'from a .+ perspective',
    'the pattern here is',
    'what this really shows',
    // condescending qualifiers
    'in theory',
    'sounds great in theory',
    'can be deceiving',
    'the real challenge isn',
    'the real trick is',
    'i\'ve actually seen the opposite',
    // lead-in AI fillers
    'quick question:',
];

// Build a single case-insensitive regex from the phrase list.
// Phrases containing regex metacharacters (like ".+") are kept as-is;
// plain strings are escaped so they match literally.
function buildBannedRegex() {
    const parts = BANNED_PHRASES.map(phrase => {
        // If the phrase already contains regex syntax, keep it raw
        if (/[.+*?^${}()|[\]\\]/.test(phrase) && phrase.includes('.+')) {
            return phrase;
        }
        // Otherwise escape for literal matching
        return phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    });
    return new RegExp(`(?:${parts.join('|')})`, 'i');
}

const BANNED_REGEX = buildBannedRegex();

/**
 * Scan a comment for banned phrases and author name usage.
 * @param {string} comment
 * @param {string} [authorName] - post author's name to check for
 * @returns {{ clean: boolean, violations: string[] }}
 */
function checkComment(comment, authorName) {
    const lower = comment.toLowerCase();
    const violations = [];

    for (const phrase of BANNED_PHRASES) {
        // For regex-style phrases, test with regex
        if (phrase.includes('.+')) {
            const re = new RegExp(phrase, 'i');
            if (re.test(comment)) {
                const match = comment.match(re);
                violations.push(match ? match[0] : phrase);
            }
        } else if (lower.includes(phrase)) {
            violations.push(phrase);
        }
    }

    // Author name gate — check if comment contains the author's first or full name
    if (authorName && authorName.trim()) {
        const nameParts = authorName.trim().split(/\s+/);
        const firstName = nameParts[0];
        // Check first name (most common: "Ben, great post" or "Michal, I agree")
        if (firstName && firstName.length > 2) {
            const nameRegex = new RegExp(`\\b${firstName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
            if (nameRegex.test(comment)) {
                violations.push(`author name: "${firstName}"`);
            }
        }
        // Also check full name if multi-part
        if (nameParts.length > 1) {
            const fullNameRegex = new RegExp(`\\b${authorName.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
            if (fullNameRegex.test(comment)) {
                violations.push(`author full name: "${authorName.trim()}"`);
            }
        }
    }

    // Dash gate — catch hyphens/em-dashes/en-dashes used to connect thoughts
    // Matches: " - ", " — ", " – " (space-dash-space pattern)
    if (/\s[\-\u2014\u2013]\s/.test(comment)) {
        violations.push('dash connecting thoughts');
    }

    return { clean: violations.length === 0, violations };
}

/**
 * Extract the post author's name from post content using a cheap LLM call.
 * Used when the caller doesn't have a separate postAuthor object.
 *
 * @param {Object} client - Anthropic SDK client
 * @param {string} postContent - The LinkedIn post text
 * @param {Object} logger
 * @returns {Promise<string|null>} — the author's name, or null if not found
 */
async function extractAuthorName(client, postContent, logger) {
    try {
        const msg = await client.messages.create({
            model: 'claude-sonnet-4-20250514',
            max_tokens: 50,
            messages: [{
                role: 'user',
                content: `Extract ONLY the author's full name from this LinkedIn post. If you can find a name, respond with just the name. If you cannot determine the author's name, respond with exactly: NONE\n\n${postContent}`
            }]
        });

        const name = msg.content
            .filter(b => b.type === 'text')
            .map(b => b.text)
            .join('')
            .trim();

        if (!name || name === 'NONE') return null;

        logger.info('Extracted author name from post', { authorName: name });
        return name;
    } catch (error) {
        logger.error('Failed to extract author name, skipping name gate', { error: error.message });
        return null;
    }
}

/**
 * LLM self-review — a cheap second call that judges the generated comment.
 * Returns { pass: true } or { pass: false, reason: string }
 *
 * @param {Object} client - Anthropic SDK client
 * @param {string} comment - The generated comment to review
 * @param {string} postContent - The original post (for context)
 * @param {Object} logger
 * @returns {Promise<{pass: boolean, reason?: string}>}
 */
async function llmReview(client, comment, postContent, logger) {
    const reviewPrompt = `You are a quality-control reviewer for LinkedIn comments. Your ONLY job is to decide if a generated comment sounds human or has AI tells.

## THE POST:
${postContent}

## THE GENERATED COMMENT:
${comment}

## CHECK FOR THESE PROBLEMS:
1. Uses banned AI phrases: "spot on", "fascinating", "what strikes me", "caught my eye", "hits hard", "resonate", "the real question is", "I've seen this pattern", "couldn't agree more", "this resonates", "love this take", "tells the real story", "speaks volumes", "drives the point home", "makes total sense"
2. Addresses the post author by name (e.g. starts with "Ben," or "Michal,")
3. Ends with a formulaic question like "Have you seen/noticed/tracked/found...?"
4. Uses dashes or hyphens to connect thoughts (space-dash-space pattern)
5. Uses fancy vocabulary that normal people don't say out loud (e.g. "trajectory", "compelling", "leverage", "seamless", "frameworks")
6. Sounds like a consultant or analyst presenting findings
7. Contains fabricated personal anecdotes that sound made up
8. Uses random ALL CAPS words for emphasis
9. Is too long (more than 4 sentences)
10. Opens by parroting or acknowledging the post content (e.g. "That 34% jump...", "The fact that...", "That stat about..."). Real comments jump straight to the commenter's own substantive input without first summarizing or restating what the post said.
11. Sounds condescending or like a know-it-all correcting the poster. Watch for: dismissive qualifiers ("in theory", "actually", "can be deceiving though"), framing like "the real challenge isn't X, it's Y", or acting like you know their topic better than they do. The comment should feel like a peer conversation, not a correction.

## RESPOND WITH EXACTLY ONE OF:
PASS
or
FAIL: [one-sentence reason]

Nothing else.`;

    try {
        const msg = await client.messages.create({
            model: 'claude-sonnet-4-20250514',
            max_tokens: 100,
            messages: [{ role: 'user', content: reviewPrompt }]
        });

        const response = msg.content
            .filter(b => b.type === 'text')
            .map(b => b.text)
            .join('')
            .trim();

        logger.info('LLM review completed', {
            result: response,
            reviewInputTokens: msg.usage?.input_tokens,
            reviewOutputTokens: msg.usage?.output_tokens,
        });

        if (response.startsWith('PASS')) {
            return { pass: true };
        }

        const reason = response.replace(/^FAIL:\s*/i, '').trim() || 'Failed LLM review';
        return { pass: false, reason };
    } catch (error) {
        // If review call fails, let the comment through rather than blocking
        logger.error('LLM review call failed, allowing comment through', { error: error.message });
        return { pass: true };
    }
}

/**
 * Generate a comment with automatic retry when banned phrases are detected
 * or LLM self-review rejects it.
 *
 * @param {Function} generateFn  — async function that returns { success, comment, error }
 * @param {Object}   logger
 * @param {Object}   [opts]
 * @param {number}   [opts.maxRetries=2] — how many extra attempts after the first
 * @param {string}   [opts.authorName] — post author name to gate against
 * @param {Object}   [opts.client] — Anthropic client for LLM review (if omitted, skips LLM review)
 * @param {string}   [opts.postContent] — post content for LLM review context
 * @returns {Promise<{success: boolean, comment?: string, error?: string}>}
 */
async function generateWithFilter(generateFn, logger, opts = {}) {
    const { maxRetries = 2, client, postContent } = opts;
    let { authorName } = opts;
    let lastResult;

    // If no author name provided but we have client + postContent, extract it
    if (!authorName && client && postContent) {
        authorName = await extractAuthorName(client, postContent, logger);
    }

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        lastResult = await generateFn();

        if (!lastResult.success) return lastResult;

        // Gate 1: banned phrases + author name
        const { clean, violations } = checkComment(lastResult.comment, authorName);

        if (!clean) {
            logger.warn('Banned phrase filter: violations detected', {
                attempt,
                violations,
                willRetry: attempt < maxRetries,
            });
            continue;
        }

        // Gate 2: LLM self-review (only if client provided)
        if (client && postContent) {
            const review = await llmReview(client, lastResult.comment, postContent, logger);
            if (!review.pass) {
                logger.warn('LLM review rejected comment', {
                    attempt,
                    reason: review.reason,
                    willRetry: attempt < maxRetries,
                });
                continue;
            }
        }

        // Passed all gates
        if (attempt > 0) {
            logger.info('Comment passed all gates after retry', { attempt });
        }
        return lastResult;
    }

    // All retries exhausted — return the last result anyway
    logger.warn('Comment filter: returning comment despite issues after max retries');
    return lastResult;
}

module.exports = { checkComment, generateWithFilter, llmReview, extractAuthorName, BANNED_PHRASES };
