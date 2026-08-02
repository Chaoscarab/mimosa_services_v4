/**
 * getScheduledTasks (Beta) — Unified task discovery and scheduling
 * 
 * This replaces the old getScheduledTasks which called algorithmScheduler once per API
 * and then tried to merge results. The beta version:
 *   1. Discovers ALL active task types (SN invites, invite cleanup, post engagement, etc.)
 *   2. Gathers their API limits into a unified task input list
 *   3. Passes everything to algorithmSchedulerBeta in a single call
 *   4. Handles time-bound tasks (posts) separately (they have fixed times, not tranch-based)
 * 
 * Output format is identical to the old version: Array<Array<{type, calls, ...}>>
 * so that processAvailableTasks() in worker.js needs no changes.
 * 
 * This function is called with `this` bound to the worker instance.
 */

const { rawQuery, readRecord } = require('../../../../utilities/database/postgres/queries/CorePgCRUD');
const { getPostsForScheduling } = require('../../../../utilities/database/postgres/query_builders/queryBuilder');
const { remainingCheck } = require('../../jobHandlers/jobUtilities/remainingCheck');
const { getUnipileAccount } = require('../../fetch_requests/getUnipileAccount');
const config = require('@config');

function expandCampaignSchedule(taskSchedule, campaignQueues) {
    if (!Array.isArray(taskSchedule) || !campaignQueues || Object.keys(campaignQueues).length === 0) {
        return taskSchedule;
    }

    const queuesByTaskType = Object.entries(campaignQueues).reduce((acc, [taskType, queue]) => {
        acc[taskType] = (Array.isArray(queue) ? queue : [])
            .map((campaign) => ({ ...campaign }))
            .filter((campaign) => campaign.remainingCalls > 0);
        return acc;
    }, {});

    return taskSchedule.map((batch) => {
        if (!Array.isArray(batch)) {
            return batch;
        }

        const expandedBatch = [];

        for (const task of batch) {
            const queue = queuesByTaskType[task.type];

            if (!queue || queue.length === 0) {
                expandedBatch.push(task);
                continue;
            }

            let callsRemaining = Number(task.calls || 0);
            while (callsRemaining > 0 && queue.length > 0) {
                if (queue[0].remainingCalls <= 0) {
                    queue.shift();
                    continue;
                }

                const allocatedCalls = Math.min(callsRemaining, queue[0].remainingCalls);
                expandedBatch.push({
                    type: task.type,
                    calls: allocatedCalls,
                    input: {
                        listCampaignId: queue[0].listCampaignId,
                        callNumber: allocatedCalls,
                    },
                });

                callsRemaining -= allocatedCalls;
                queue[0].remainingCalls -= allocatedCalls;
                if (queue[0].remainingCalls <= 0) {
                    queue.shift();
                }
            }
        }

        return expandedBatch;
    });
}

async function getScheduledTasksBeta() {
    try {
        // ── 1. Load API limits from SQLite, cross-reference with PostgreSQL ──
        let apis = await this.sqlite.helpers.getApiLimitsByAccount(this.id);

        let pgApiRecords = await readRecord('ApiLimitsAndUsage', { mediaAccountId: this.mediaAccountId }, this.logger);
        if (pgApiRecords?.data?.length > 0) {
            for (let i = 0; i < apis.length; i++) {
                const pgRecord = pgApiRecords.data.find(r => r.apiLabel === apis[i].api_label);
                if (pgRecord) {
                    const sqliteDay = apis[i].calls_made_day || 0;
                    const pgDay = pgRecord.calls_made_day || 0;
                    const sqliteWeek = apis[i].calls_made_week || 0;
                    const pgWeek = pgRecord.calls_made_week || 0;
                    const sqliteMonth = apis[i].calls_made_month || 0;
                    const pgMonth = pgRecord.calls_made_month || 0;
                    if (pgDay > sqliteDay || pgWeek > sqliteWeek || pgMonth > sqliteMonth) {
                        this.logger.info(`Correcting API usage from PostgreSQL for ${apis[i].api_label}`, {
                            sqliteDay, pgDay, sqliteWeek, pgWeek, sqliteMonth, pgMonth
                        });
                        apis[i].calls_made_day = Math.max(sqliteDay, pgDay);
                        apis[i].calls_made_week = Math.max(sqliteWeek, pgWeek);
                        apis[i].calls_made_month = Math.max(sqliteMonth, pgMonth);
                    }
                }
            }
        }

        // ── 2. Check Unipile account & Sales Navigator subscription ──
        let unipileAccount = await getUnipileAccount(this.id, this.logger);
        let hasSalesNavigator = false;

        if (unipileAccount.error || !unipileAccount.response) {
            this.logger.warn('Failed to retrieve Unipile account for subscription check', {
                accountId: this.id,
                error: unipileAccount.error
            });
        } else {
            hasSalesNavigator = unipileAccount.response.connection_params?.im?.premiumFeatures?.includes('sales_navigator') ?? false;
            this.logger.info('Sales Navigator subscription check', {
                accountId: this.id,
                hasSalesNavigator,
                premiumFeatures: unipileAccount.response.connection_params?.im?.premiumFeatures || []
            });
        }

        // ── 3. Discover all active task sources ──
        const taskInputs = [];
        const listCampaignQueues = {
            LIST_CAMPAIGN_POST_SEARCH: [],
            list_followup: [],
        };

        // 3a. Sales Navigator invite forms
        const activeSNInviteQuery = {
            text: `SELECT snr.id, snr."peopleSearchId" as "snPeopleSearchId", snr."connectionMessageId" as "snConnectionMessageId", sns."formState"
                   FROM "snpeoplesearch_connectionmessage" snr
                   JOIN "snpeoplesearch" sns ON sns.id = snr."peopleSearchId"
                   WHERE snr."mediaAccountId" = $1 
                   AND snr."isActive" = TRUE 
                   AND snr."isCompleted" = FALSE
                   AND (sns."formState" IS NULL OR sns."formState" != 'exhausted')
                   AND (snr."scheduledDate" IS NULL OR DATE(snr."scheduledDate") <= CURRENT_DATE)`,
            values: [this.mediaAccountId]
        };
        const activeSNInviteForms = await rawQuery(activeSNInviteQuery, this.logger);
        this.logger.info(`Found ${activeSNInviteForms.rowCount} active Sales Navigator invite forms`);

        if (activeSNInviteForms.rowCount > 0 && hasSalesNavigator) {
            const api = apis.find(a => a.api_label === 'LINKEDIN_SALES_NAVIGATOR_MESSAGE');
            if (api) {
                const apiCheck = remainingCheck(api);
                this.logger.info('SN invite API check', {
                    apiLabel: api.api_label,
                    canCall: apiCheck.canCall,
                    remainingDay: apiCheck.remainingDay,
                    remainingWeek: apiCheck.remainingWeek,
                });
                if (apiCheck.canCall) {
                    // Use config limits as authoritative
                    const apiCfg = config.APIs?.find(a => a.label === 'LINKEDIN_SALES_NAVIGATOR_MESSAGE');
                    taskInputs.push({
                        apiLabel: 'LINKEDIN_SALES_NAVIGATOR_MESSAGE',
                        taskType: 'LINKEDIN_SALES_NAVIGATOR_MESSAGE',
                        delayMin: api.delay_min,
                        delayMax: api.delay_max,
                        limitDay: apiCfg?.limit_day ?? api.limit_day,
                        limitWeek: apiCfg?.limit_week ?? api.limit_week,
                        callsMadeDay: api.calls_made_day,
                        callsMadeWeek: api.calls_made_week,
                        weekConstrained: true,
                    });
                }
            }
        } else if (activeSNInviteForms.rowCount > 0 && !hasSalesNavigator) {
            this.logger.warn('Active SN invite forms exist but account lacks Sales Navigator subscription');
        }

        // 3a2. Sales Navigator LLM invite forms
        const activeSNLLMInviteQuery = {
            text: `SELECT slr.id, slr."peopleSearchId" as "snPeopleSearchId", sns."formState"
                   FROM "snpeoplesearch_llmoutreach" slr
                   JOIN "snpeoplesearch" sns ON sns.id = slr."peopleSearchId"
                   WHERE slr."mediaAccountId" = $1
                   AND slr."isActive" = TRUE
                   AND slr."isCompleted" = FALSE
                   AND (sns."formState" IS NULL OR sns."formState" != 'exhausted')
                   AND (slr."scheduledDate" IS NULL OR DATE(slr."scheduledDate") <= CURRENT_DATE)`,
            values: [this.mediaAccountId]
        };
        const activeSNLLMInviteForms = await rawQuery(activeSNLLMInviteQuery, this.logger);
        this.logger.info(`Found ${activeSNLLMInviteForms.rowCount} active Sales Navigator LLM invite forms`);

        if (activeSNLLMInviteForms.rowCount > 0) {
            if (!hasSalesNavigator) {
                this.logger.warn('SN LLM invite forms found while Sales Navigator subscription check is false; scheduling anyway', {
                    accountId: this.id,
                    formsFound: activeSNLLMInviteForms.rowCount
                });
            }
            const api = apis.find(a => a.api_label === 'LINKEDIN_SALES_NAVIGATOR_MESSAGE');
            if (api) {
                const apiCheck = remainingCheck(api);
                if (apiCheck.canCall) {
                    const apiCfg = config.APIs?.find(a => a.label === 'LINKEDIN_SALES_NAVIGATOR_MESSAGE');
                    taskInputs.push({
                        apiLabel: 'LINKEDIN_SALES_NAVIGATOR_MESSAGE',
                        taskType: 'LINKEDIN_SALES_NAVIGATOR_MESSAGE_LLM',
                        delayMin: api.delay_min,
                        delayMax: api.delay_max,
                        limitDay: apiCfg?.limit_day ?? api.limit_day,
                        limitWeek: apiCfg?.limit_week ?? api.limit_week,
                        callsMadeDay: api.calls_made_day,
                        callsMadeWeek: api.calls_made_week,
                        weekConstrained: true,
                    });
                }
            }
        }

        // 3a3. Classic LLM invite forms
        const activeClassicLLMInviteQuery = {
            text: `SELECT clr.id, clr."peopleSearchId" as "peopleSearchId", cps."formState"
                   FROM "cpeoplesearch_llmoutreach" clr
                   JOIN "cpeoplesearch" cps ON cps.id = clr."peopleSearchId"
                   WHERE clr."mediaAccountId" = $1
                   AND clr."isActive" = TRUE
                   AND clr."isCompleted" = FALSE
                   AND (cps."formState" IS NULL OR cps."formState" != 'exhausted')
                   AND (clr."scheduledDate" IS NULL OR DATE(clr."scheduledDate") <= CURRENT_DATE)`,
            values: [this.mediaAccountId]
        };
        const activeClassicLLMInviteForms = await rawQuery(activeClassicLLMInviteQuery, this.logger);
        this.logger.info(`Found ${activeClassicLLMInviteForms.rowCount} active classic LLM invite forms`);

        if (activeClassicLLMInviteForms.rowCount > 0) {
            const api = apis.find(a => a.api_label === 'LINKEDIN_INVITE_CLASSIC');
            if (api) {
                const apiCheck = remainingCheck(api);
                if (apiCheck.canCall) {
                    const apiCfg = config.APIs?.find(a => a.label === 'LINKEDIN_INVITE_CLASSIC');
                    taskInputs.push({
                        apiLabel: 'LINKEDIN_INVITE_CLASSIC',
                        taskType: 'LINKEDIN_INVITE_CLASSIC_LLM',
                        delayMin: api.delay_min,
                        delayMax: api.delay_max,
                        limitDay: apiCfg?.limit_day ?? api.limit_day,
                        limitWeek: apiCfg?.limit_week ?? api.limit_week,
                        callsMadeDay: api.calls_made_day,
                        callsMadeWeek: api.calls_made_week,
                        weekConstrained: true,
                    });
                }
            }
        }

        // 3b. Read media account (needed for invite cleanup check)
        const mediaAccount = await readRecord('MediaAccount', { id: this.mediaAccountId }, this.logger);
        let accountData = mediaAccount.data;
        if (Array.isArray(accountData) && accountData.length > 0) {
            accountData = accountData[0];
        } else if (!accountData || (Array.isArray(accountData) && accountData.length === 0)) {
            this.logger.warn('Media account not found for scheduling', { mediaAccountId: this.mediaAccountId });
            return [[]];
        }

        // 3c. Invite cleanup
        {
            const ONE_WEEK_MS = 7 * 24 * 60 * 60 * 1000;
            const cleanedCompleted = accountData.cleanedCompleted ? new Date(accountData.cleanedCompleted).getTime() : null;
            const needsCleanup = !cleanedCompleted || (Date.now() - cleanedCompleted) >= ONE_WEEK_MS;

            if (needsCleanup) {
                const cleanupApi = apis.find(a => a.api_label === 'INVITE_CLEANUP');
                if (cleanupApi) {
                    const apiCheck = remainingCheck(cleanupApi);
                    if (apiCheck.canCall) {
                        const apiCfg = config.APIs?.find(a => a.label === 'INVITE_CLEANUP');
                        taskInputs.push({
                            apiLabel: 'INVITE_CLEANUP',
                            taskType: 'INVITE_CLEANUP',
                            delayMin: cleanupApi.delay_min,
                            delayMax: cleanupApi.delay_max,
                            limitDay: apiCfg?.limit_day ?? cleanupApi.limit_day,
                            limitWeek: apiCfg?.limit_week ?? cleanupApi.limit_week,
                            callsMadeDay: cleanupApi.calls_made_day,
                            callsMadeWeek: cleanupApi.calls_made_week,
                            weekConstrained: true,
                        });
                    } else {
                        this.logger.info('Invite cleanup API limits exceeded', { apiCheck });
                    }
                }
            } else {
                this.logger.info('Invite cleanup skipped — cleanedCompleted is recent', {
                    cleanedCompleted: accountData.cleanedCompleted,
                    ageMs: Date.now() - cleanedCompleted
                });
            }
        }

        // 3d. Posts — these are time-bound, not tranch-scheduled
        const postQuery = getPostsForScheduling(this.mediaAccountId);
        if (this.date) {
            postQuery.text = postQuery.text.replace('NOW()', `'${this.date.toISOString()}'::timestamptz`);
        }
        const scheduledPosts = await rawQuery(postQuery, this.logger);
        this.logger.info(`Found ${scheduledPosts.rowCount} scheduled posts for today`);

        if (scheduledPosts.rowCount > 0) {
            const postApi = apis.find(a => a.api_label === 'LINKEDIN_CREATE_POST');
            if (postApi) {
                const apiCheck = remainingCheck(postApi);
                if (apiCheck.canCall) {
                    for (const post of scheduledPosts.data) {
                        this.timeBoundTasks.push({
                            type: 'LINKEDIN_CREATE_POST',
                            calls: 1,
                            scheduledTime: new Date(post.postDate)
                        });
                    }
                    this.timeBoundTasks.sort((a, b) => a.scheduledTime - b.scheduledTime);
                    this.logger.info(`Added ${scheduledPosts.rowCount} posts to timeBoundTasks`, {
                        scheduledTimes: this.timeBoundTasks.map(t => t.scheduledTime.toISOString())
                    });
                } else {
                    this.logger.warn('Cannot schedule posts: LINKEDIN_CREATE_POST API limits check failed', {
                        limitDay: postApi.limit_day,
                        limitWeek: postApi.limit_week,
                        callsMadeDay: postApi.calls_made_day,
                        callsMadeWeek: postApi.calls_made_week,
                        postCount: scheduledPosts.rowCount,
                        remainingDay: apiCheck.remainingDay,
                        remainingWeek: apiCheck.remainingWeek,
                    });
                }
            }
        }

        // 3e. Post engagement searches
        try {
            const activePostEngagementQuery = {
                text: `SELECT pes.id, pes.name, pes."formState"
                       FROM "post_engagement_search" pes
                       WHERE pes."mediaAccountId" = $1
                       AND pes."isActive" = TRUE`,
                values: [this.mediaAccountId]
            };
            const activePostEngagementForms = await rawQuery(activePostEngagementQuery, this.logger);
            this.logger.info(`Found ${activePostEngagementForms.rowCount} active post engagement searches`);

            if (activePostEngagementForms.rowCount > 0) {
                const api = apis.find(a => a.api_label === 'LINKEDIN_CLASSIC_PEOPLE_SEARCH');
                if (api) {
                    const apiCheck = remainingCheck(api);
                    if (apiCheck.canCall) {
                        const apiCfg = config.APIs?.find(a => a.label === 'LINKEDIN_CLASSIC_PEOPLE_SEARCH');
                        taskInputs.push({
                            apiLabel: 'LINKEDIN_CLASSIC_PEOPLE_SEARCH',
                            taskType: 'post_engagement',
                            delayMin: api.delay_min,
                            delayMax: api.delay_max,
                            limitDay: apiCfg?.limit_day ?? api.limit_day,
                            limitWeek: apiCfg?.limit_week ?? api.limit_week,
                            callsMadeDay: api.calls_made_day,
                            callsMadeWeek: api.calls_made_week,
                            weekConstrained: false, // high limit, not meaningfully paced weekly
                        });
                    }
                }
            }
        } catch (postEngagementError) {
            this.logger.warn('Post engagement scheduling skipped (table may not exist yet)', {
                error: postEngagementError.message
            });
        }

        // 3f. List campaigns imported from Word documents
        try {
            const activeListCampaignQuery = {
                text: `SELECT lc.id, lc.name, lc."scheduledDate", COUNT(la.id) AS "pendingCount"
                       FROM list_campaign lc
                       JOIN list_account la ON la."listCampaignId" = lc.id
                       WHERE lc."workerId" = $1
                       AND lc.active = TRUE
                       AND (lc."scheduledDate" IS NULL OR DATE(lc."scheduledDate") <= CURRENT_DATE)
                       AND la.sent = FALSE
                       GROUP BY lc.id, lc.name, lc."scheduledDate"
                       HAVING COUNT(la.id) > 0`,
                values: [this.mediaAccountId]
            };
            const activeListCampaigns = await rawQuery(activeListCampaignQuery, this.logger);
            this.logger.info(`Found ${activeListCampaigns.rowCount} active list campaigns`);

            if (activeListCampaigns.rowCount > 0) {
                const totalPending = activeListCampaigns.data.reduce((sum, row) => sum + Number(row.pendingCount || 0), 0);
                const profileApi = apis.find(a => a.api_label === 'LINKEDIN_GET_PROFILE_BY_IDENTIFIER');
                const postApi = apis.find(a => a.api_label === 'CONTENT_COACH_POST_SEARCH');
                const commentApi = apis.find(a => a.api_label === 'CONTENT_COACH_COMMENT');

                if (totalPending <= 0) {
                    this.logger.info('List campaign post search scheduling skipped: no unsent list accounts');
                }

                if (!profileApi || !postApi || !commentApi) {
                    this.logger.warn('List campaign post search scheduling skipped: required API limits missing', {
                        hasProfileApi: Boolean(profileApi),
                        hasPostApi: Boolean(postApi),
                        hasCommentApi: Boolean(commentApi),
                    });
                }

                if (totalPending > 0 && profileApi && postApi && commentApi) {
                    const profileCheck = remainingCheck(profileApi);
                    const postCheck = remainingCheck(postApi);
                    const commentCheck = remainingCheck(commentApi);

                    if (!profileCheck.canCall || !postCheck.canCall || !commentCheck.canCall) {
                        this.logger.info('List campaign post search scheduling skipped: API limit reached', {
                            totalPending,
                            profileApi: {
                                remainingDay: profileCheck.remainingDay,
                                remainingWeek: profileCheck.remainingWeek,
                                remainingMonth: profileCheck.remainingMonth,
                            },
                            postApi: {
                                remainingDay: postCheck.remainingDay,
                                remainingWeek: postCheck.remainingWeek,
                                remainingMonth: postCheck.remainingMonth,
                            },
                            commentApi: {
                                remainingDay: commentCheck.remainingDay,
                                remainingWeek: commentCheck.remainingWeek,
                                remainingMonth: commentCheck.remainingMonth,
                            },
                        });
                    }

                    if (profileCheck.canCall && postCheck.canCall && commentCheck.canCall) {
                        activeListCampaigns.data.forEach((campaign) => {
                            listCampaignQueues.LIST_CAMPAIGN_POST_SEARCH.push({
                                listCampaignId: campaign.id,
                                remainingCalls: Number(campaign.pendingCount || 0),
                            });
                        });

                        const remainingDay = Math.max(0, Math.min(
                            (profileApi.limit_day || 0) - (profileApi.calls_made_day || 0),
                            (postApi.limit_day || 0) - (postApi.calls_made_day || 0),
                            (commentApi.limit_day || 0) - (commentApi.calls_made_day || 0)
                        ));
                        const remainingWeek = Math.max(0, Math.min(
                            (profileApi.limit_week || 0) - (profileApi.calls_made_week || 0),
                            (postApi.limit_week || 0) - (postApi.calls_made_week || 0),
                            (commentApi.limit_week || 0) - (commentApi.calls_made_week || 0)
                        ));

                        if (remainingDay > 0 && remainingWeek > 0) {
                            taskInputs.push({
                                apiLabel: 'LIST_CAMPAIGN_POST_SEARCH',
                                taskType: 'LIST_CAMPAIGN_POST_SEARCH',
                                delayMin: profileApi.delay_min + postApi.delay_min + commentApi.delay_min,
                                delayMax: profileApi.delay_max + postApi.delay_max + commentApi.delay_max,
                                limitDay: Math.min(totalPending, remainingDay),
                                limitWeek: Math.min(totalPending, remainingWeek),
                                callsMadeDay: 0,
                                callsMadeWeek: 0,
                                weekConstrained: true,
                            });
                        }
                    }
                }
            }

            // Follow-up invites only go out once the comment outreach entry is at least 3 days old.
            const outreachConnectionQueueQuery = {
                text: `SELECT lc.id, lc.name, lc."scheduledDate", COUNT(lco.id) AS "pendingCount"
                       FROM list_campaign lc
                       JOIN list_campaign_outreach lco ON lco."listCampaignId" = lc.id
                       LEFT JOIN "Invitation" inv
                         ON inv."invitedUserId" = lco."profileId"
                        AND inv."mediaAccountId" = lc."workerId"
                       WHERE lc."workerId" = $1
                       AND lc.active = TRUE
                       AND lco.sent = TRUE
                       AND inv.id IS NULL
                       AND lco."createdAt" <= NOW() - INTERVAL '3 days'
                       AND (lc."scheduledDate" IS NULL OR DATE(lc."scheduledDate") <= CURRENT_DATE)
                       GROUP BY lc.id, lc.name, lc."scheduledDate"
                       HAVING COUNT(lco.id) > 0`,
                values: [this.mediaAccountId]
            };

            const campaignsWithPendingConnections = await rawQuery(outreachConnectionQueueQuery, this.logger);
            this.logger.info(`Found ${campaignsWithPendingConnections.rowCount} list campaign(s) with follow-up connection requests due`);
            if (campaignsWithPendingConnections.rowCount > 0) {
                const inviteApi = apis.find(a => a.api_label === 'LINKEDIN_INVITE_CLASSIC');
                if (!inviteApi) {
                    this.logger.warn('List campaign connection request scheduling skipped: LINKEDIN_INVITE_CLASSIC API limits missing');
                }
                if (inviteApi) {
                    const inviteApiCheck = remainingCheck(inviteApi);
                    if (!inviteApiCheck.canCall) {
                        this.logger.info('List follow-up scheduling skipped: invite API limit reached', {
                            remainingDay: inviteApiCheck.remainingDay,
                            remainingWeek: inviteApiCheck.remainingWeek,
                            remainingMonth: inviteApiCheck.remainingMonth,
                        });
                    }
                    if (inviteApiCheck.canCall) {
                        campaignsWithPendingConnections.data.forEach((campaign) => {
                            listCampaignQueues.list_followup.push({
                                listCampaignId: campaign.id,
                                remainingCalls: Number(campaign.pendingCount || 0),
                            });
                        });

                        const totalConnectionCandidates = campaignsWithPendingConnections.data.reduce(
                            (sum, row) => sum + Number(row.pendingCount || 0),
                            0
                        );
                        const apiCfg = config.APIs?.find(a => a.label === 'LINKEDIN_INVITE_CLASSIC');
                        const remainingInviteDay = Math.max(0, (inviteApi.limit_day || 0) - (inviteApi.calls_made_day || 0));
                        const remainingInviteWeek = Math.max(0, (inviteApi.limit_week || 0) - (inviteApi.calls_made_week || 0));

                        if (remainingInviteDay > 0 && remainingInviteWeek > 0) {
                            taskInputs.push({
                                apiLabel: 'LIST_CAMPAIGN_CONNECTION_REQUEST',
                                taskType: 'list_followup',
                                delayMin: inviteApi.delay_min,
                                delayMax: inviteApi.delay_max,
                                limitDay: Math.min(totalConnectionCandidates, apiCfg?.limit_day ?? remainingInviteDay, remainingInviteDay),
                                limitWeek: Math.min(totalConnectionCandidates, apiCfg?.limit_week ?? remainingInviteWeek, remainingInviteWeek),
                                callsMadeDay: 0,
                                callsMadeWeek: 0,
                                weekConstrained: true,
                            });
                        }
                    }
                }
            } else {
                this.logger.info('List follow-up scheduling skipped: no outreach profiles older than 3 days pending invite');
            }
        } catch (listCampaignError) {
            this.logger.warn('List campaign scheduling skipped (table may not exist yet)', {
                error: listCampaignError.message
            });
        }

        // ── 4. Call unified scheduler ──
        this.logger.info(`Task discovery complete: ${taskInputs.length} schedulable task types found`, {
            types: taskInputs.map(t => t.taskType),
        });

        let taskSchedule;
        if (taskInputs.length > 0) {
            const result = await this.algorithmSchedulerBeta(taskInputs);
            taskSchedule = result.callsArr;
            taskSchedule = expandCampaignSchedule(taskSchedule, listCampaignQueues);
            this.logger.info(`Unified scheduler returned ${result.totalCalls} calls in ${result.totalTranches} tranches`);
        } else {
            // No active task types — still handle test workers and empty schedule
            taskSchedule = [];
        }

        // ── 5. Handle edge cases ──

        // Test workers with no tasks need at least an empty structure
        if (taskSchedule.length === 0) {
            this.logger.info(`No scheduled tasks for today for worker id: ${this.id}`);
            if (this.testId && config.dev.timeOutOverride) {
                taskSchedule = [[]];
            }
            if (taskSchedule.length === 0) {
                taskSchedule = [[]];
            }
        }

        this.logger.info(`Returning ${taskSchedule.length} task batches for worker ${this.id}`);
        return taskSchedule;

    } catch (e) {
        this.logger.error(`Error fetching scheduled tasks for worker id: ${this.id}`, e);
        throw e;
    }
}

module.exports = { getScheduledTasksBeta };
