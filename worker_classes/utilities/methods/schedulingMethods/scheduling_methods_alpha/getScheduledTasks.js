const { rawQuery, readRecord } = require('../../../../utilities/database/postgres/queries/CorePgCRUD');
const { getPosts, getPostsForScheduling, getActiveInviteSequence } = require('../../../../utilities/database/postgres/query_builders/queryBuilder');
const { remainingCheck } = require('../../jobHandlers/jobUtilities/remainingCheck');
const { getUnipileAccount } = require('../../fetch_requests/getUnipileAccount');
const config = require('@config');

async function getScheduledTasks() {

   try {
       // Get posts scheduled for today
       //get unipile account when premium apis are enabled
       let apis = await this.sqlite.helpers.getApiLimitsByAccount(this.id);

       // Cross-reference with PostgreSQL to account for calls already made today
       // (SQLite may be stale if a previous worker session didn't sync back before exiting)
       let pgApiRecords = await readRecord("ApiLimitsAndUsage", {mediaAccountId: this.mediaAccountId}, this.logger);
       if (pgApiRecords && pgApiRecords.data && pgApiRecords.data.length > 0) {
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

       // Check if account has active Sales Navigator subscription
       let unipileAccount = await getUnipileAccount(this.id, this.logger);
       let hasSalesNavigator = false;
       
       if(unipileAccount.error || !unipileAccount.response){
           this.logger.warn('Failed to retrieve Unipile account for subscription check', {
               accountId: this.id,
               error: unipileAccount.error
           });
       } else {
           hasSalesNavigator = unipileAccount.response.connection_params?.im?.premiumFeatures?.includes('sales_navigator') ?? false;
           this.logger.info('Sales Navigator subscription check', {
               accountId: this.id,
               hasSalesNavigator: hasSalesNavigator,
               premiumFeatures: unipileAccount.response.connection_params?.im?.premiumFeatures || []
           });
       }

       // Check for active invite sequences scheduled for today or earlier
       // // Classic LinkedIn invite forms - DEPRECATED
       // let activeInviteQuery = {
       //     text: `SELECT psm.id, psm."peopleSearchId", psm."connectionMessageId", ps."formState"
       //            FROM "cpeoplesearch_connectionmessage" psm
       //            JOIN "cpeoplesearch" ps ON ps.id = psm."peopleSearchId"
       //            WHERE psm."mediaAccountId" = $1 
       //            AND psm."isActive" = TRUE 
       //            AND psm."isCompleted" = FALSE
       //            AND (ps."formState" IS NULL OR ps."formState" != 'exhausted')
       //            AND (psm."scheduledDate" IS NULL OR DATE(psm."scheduledDate") <= CURRENT_DATE)`,
       //     values: [this.mediaAccountId]
       // };
       // let activeInviteForms = await rawQuery(activeInviteQuery, this.logger);

       // Sales Navigator invite forms
       let activeSNInviteQuery = {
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
       let activeSNInviteForms = await rawQuery(activeSNInviteQuery, this.logger);
       // this.logger.info(`Found ${activeInviteForms.rowCount} active invite forms (not exhausted)`);
       this.logger.info(`Found ${activeSNInviteForms.rowCount} active Sales Navigator invite forms (not exhausted)`);

       let query = getPostsForScheduling(this.mediaAccountId);
       if(this.date){
        query.text = query.text.replace("NOW()", `'${this.date.toISOString()}'::timestamptz`)
       }
       let scheduledPosts = await rawQuery(query, this.logger);
       this.logger.info(`Found ${scheduledPosts.rowCount} scheduled posts for today`);

       let taskSchedule = [];
       
       // // Schedule classic connection requests if any active invite forms exist - DEPRECATED
       // if(activeInviteForms.rowCount > 0){
       //      let api = apis.filter(api => api.api_label === "LINKEDIN_INVITE_CLASSIC")[0];
       //      if(!api){
       //          throw new Error('No API method found for label: LINKEDIN_INVITE_CLASSIC');
       //      }
       //
       //      let apiCheck = remainingCheck(api);
       //      if(apiCheck.canCall){
       //          //type: any, delayMin: any, delayMax: any, dayOfWeekOverride?: null, usageOverride?: null
       //          //{limit_week: 200, limit_day: 80, calls_made_week: 0, calls_made_day: 0}
       //          let algRes = await this.alogorithemScheduler(api.api_label, api.delay_min, api.delay_max, null, {limit_set_week: api.limit_set_week, limit_set_day: api.limit_set_day, limit_week: api.limit_week, limit_day: api.limit_day, calls_made_week: api.calls_made_week, calls_made_day: api.calls_made_day});
       //          taskSchedule = algRes.callsArr; // Already returns array of arrays
       //          this.logger.info(`Scheduled ${algRes.totalCalls} classic connection request calls in ${algRes.totalTranches} tranches`);
       //      }  
       // }

       // Schedule Sales Navigator connection requests if any active SN invite forms exist
       if(activeSNInviteForms.rowCount > 0){
            this.logger.info('Processing SN invite forms', {
                accountId: this.id,
                snFormsFound: activeSNInviteForms.rowCount,
                hasSalesNavigator: hasSalesNavigator,
                unipileAccountExists: !!unipileAccount.response
            });
            
            if(!hasSalesNavigator){
                this.logger.warn('Account does not have active Sales Navigator subscription - skipping SN invites', {
                    accountId: this.id,
                    snFormsFound: activeSNInviteForms.rowCount,
                    premiumFeatures: unipileAccount.response?.connection_params?.im?.premiumFeatures || [],
                    unipileError: unipileAccount.error?.message || 'none'
                });
            } else {
                this.logger.info('Sales Navigator subscription confirmed - proceeding with task creation', {
                    accountId: this.id
                });
                
                // Use LINKEDIN_SALES_NAVIGATOR_MESSAGE since that's what sendLISNInvites actually uses
                let api = apis.filter(api => api.api_label === "LINKEDIN_SALES_NAVIGATOR_MESSAGE")[0];
                if(!api){
                    throw new Error('No API method found for label: LINKEDIN_SALES_NAVIGATOR_MESSAGE');
                }

                this.logger.info('API limits check', {
                    apiLabel: api.api_label,
                    limitDay: api.limit_day,
                    callsMadeDay: api.calls_made_day,
                    limitWeek: api.limit_week,
                    callsMadeWeek: api.calls_made_week,
                    limitMonth: api.limit_month,
                    callsMadeMonth: api.calls_made_month,
                    overLimitDay: api.calls_made_day - api.limit_day,
                    overLimitWeek: api.calls_made_week - api.limit_week
                });

                let apiCheck = remainingCheck(api);
                this.logger.info('API check result', {
                    canCall: apiCheck.canCall,
                    reason: apiCheck.reason || 'passed'
                });
                
                if(apiCheck.canCall){
                    this.logger.info('Calling algorithmScheduler for SN invites', {
                        apiLabel: api.api_label,
                        delayMin: api.delay_min,
                        delayMax: api.delay_max
                    });
                    
                    let algRes = await this.alogorithemScheduler(api.api_label, api.delay_min, api.delay_max, null, {limit_set_week: api.limit_set_week, limit_set_day: api.limit_set_day, limit_week: api.limit_week, limit_day: api.limit_day, calls_made_week: api.calls_made_week, calls_made_day: api.calls_made_day});
                    
                    this.logger.info('AlgorithmScheduler result for SN invites', {
                        totalCalls: algRes.totalCalls,
                        totalTranches: algRes.totalTranches,
                        callsArrLength: algRes.callsArr?.length || 0
                    });
                    
                    if(taskSchedule.length === 0){
                        // No classic invites scheduled, use SN schedule as base
                        taskSchedule = algRes.callsArr;
                        this.logger.info(`Scheduled ${algRes.totalCalls} Sales Navigator connection request calls in ${algRes.totalTranches} tranches`);
                    }else{
                        // Classic invites already scheduled, merge SN invites into tranches
                        algRes.callsArr.forEach((tranche, index) => {
                            if(index < taskSchedule.length){
                                taskSchedule[index].push(...tranche);
                            }else{
                                taskSchedule.push(tranche);
                            }
                        });
                        this.logger.info(`Merged ${algRes.totalCalls} Sales Navigator connection request calls into schedule`);
                    }
                } else {
                    this.logger.warn('API limits prevent SN invite task creation', {
                        apiLabel: api.api_label,
                        checkResult: apiCheck
                    });
                }  
            }
       }

       // Read media account early - needed for cleanedCompleted check and later logic
       const mediaAccount = await readRecord(
            'MediaAccount', 
            { id: this.mediaAccountId },
            this.logger
        );

        // Validate mediaAccount exists and extract if array
        let accountData = mediaAccount.data;
        if (Array.isArray(accountData) && accountData.length > 0) {
            accountData = accountData[0];
        } else if (!accountData || (Array.isArray(accountData) && accountData.length === 0)) {
            this.logger.warn('Media account not found for scheduling', { mediaAccountId: this.mediaAccountId });
            return [[]];
        }

       // Schedule invite cleanup to cancel old pending invitations
       // Uses its own API limit (INVITE_CLEANUP: 100/day, 250/week) and algorithm scheduler
       // Only runs if cleanedCompleted is null or older than one week
       {
            const ONE_WEEK_MS = 7 * 24 * 60 * 60 * 1000;
            const cleanedCompleted = accountData.cleanedCompleted ? new Date(accountData.cleanedCompleted).getTime() : null;
            const needsCleanup = !cleanedCompleted || (Date.now() - cleanedCompleted) >= ONE_WEEK_MS;

            if(needsCleanup){
                const cleanupApi = apis.filter(api => api.api_label === "INVITE_CLEANUP")[0];
                if(cleanupApi){
                    const cleanupApiCheck = remainingCheck(cleanupApi);
                    if(cleanupApiCheck.canCall){
                        const algRes = await this.alogorithemScheduler('INVITE_CLEANUP', cleanupApi.delay_min, cleanupApi.delay_max, null, {
                            limit_set_week: cleanupApi.limit_set_week,
                            limit_set_day: cleanupApi.limit_set_day,
                            limit_week: cleanupApi.limit_week,
                            limit_day: cleanupApi.limit_day,
                            calls_made_week: cleanupApi.calls_made_week,
                            calls_made_day: cleanupApi.calls_made_day
                        });

                        this.logger.info('AlgorithmScheduler result for invite cleanup', {
                            totalCalls: algRes.totalCalls,
                            totalTranches: algRes.totalTranches,
                            callsArrLength: algRes.callsArr?.length || 0
                        });

                        if(taskSchedule.length === 0){
                            taskSchedule = algRes.callsArr;
                            this.logger.info(`Scheduled ${algRes.totalCalls} invite cleanup calls in ${algRes.totalTranches} tranches`);
                        } else {
                            algRes.callsArr.forEach((tranche, index) => {
                                if(index < taskSchedule.length){
                                    taskSchedule[index].push(...tranche);
                                } else {
                                    taskSchedule.push(tranche);
                                }
                            });
                            this.logger.info(`Merged ${algRes.totalCalls} invite cleanup calls into schedule`);
                        }
                    } else {
                        this.logger.info('API limits prevent invite cleanup scheduling', {
                            apiLabel: cleanupApi.api_label,
                            checkResult: cleanupApiCheck
                        });
                    }
                }
            } else {
                this.logger.info('Invite cleanup skipped - cleanedCompleted is recent', {
                    cleanedCompleted: accountData.cleanedCompleted,
                    ageMs: Date.now() - cleanedCompleted
                });
            }
       }

       // Add posts to timeBoundTasks instead of task schedule
       if(scheduledPosts.rowCount > 0){
            let api = apis.filter(api => api.api_label === "LINKEDIN_CREATE_POST")[0];
            if(!api){
                throw new Error('No API method found for label: LINKEDIN_CREATE_POST');
            }
            let apiCheck = remainingCheck(api);
            if(apiCheck.canCall){
                for(const post of scheduledPosts.data){
                    this.timeBoundTasks.push({
                        type: "LINKEDIN_CREATE_POST",
                        calls: 1,
                        scheduledTime: new Date(post.postDate)
                    });
                }
                // Sort by scheduled time (earliest first)
                this.timeBoundTasks.sort((a, b) => a.scheduledTime - b.scheduledTime);
                this.logger.info(`Added ${scheduledPosts.rowCount} posts to timeBoundTasks`, {
                    scheduledTimes: this.timeBoundTasks.map(t => t.scheduledTime.toISOString())
                });
            } else {
                this.logger.warn('Cannot schedule posts: LINKEDIN_CREATE_POST API limits check failed', {
                    limitDay: api.limit_day,
                    limitWeek: api.limit_week,
                    limitMonth: api.limit_month,
                    callsMadeDay: api.calls_made_day,
                    callsMadeWeek: api.calls_made_week,
                    callsMadeMonth: api.calls_made_month,
                    postCount: scheduledPosts.rowCount,
                    remainingDay: apiCheck.remainingDay,
                    remainingWeek: apiCheck.remainingWeek,
                    remainingMonth: apiCheck.remainingMonth
                });
            }
       }


       // Schedule post engagement tasks if any active post engagement searches exist
       try {
           let activePostEngagementQuery = {
               text: `SELECT pes.id, pes.name, pes."formState"
                      FROM "post_engagement_search" pes
                      WHERE pes."mediaAccountId" = $1
                      AND pes."isActive" = TRUE`,
               values: [this.mediaAccountId]
           };
           let activePostEngagementForms = await rawQuery(activePostEngagementQuery, this.logger);
           this.logger.info(`Found ${activePostEngagementForms.rowCount} active post engagement searches`);

           if (activePostEngagementForms.rowCount > 0) {
                let api = apis.filter(api => api.api_label === "LINKEDIN_CLASSIC_PEOPLE_SEARCH")[0];
                if (api) {
                    let apiCheck = remainingCheck(api);
                    if (apiCheck.canCall) {
                        let algRes = await this.alogorithemScheduler(api.api_label, api.delay_min, api.delay_max, null, {
                            limit_set_week: api.limit_set_week,
                            limit_set_day: api.limit_set_day,
                            limit_week: api.limit_week,
                            limit_day: api.limit_day,
                            calls_made_week: api.calls_made_week,
                            calls_made_day: api.calls_made_day
                        });

                        this.logger.info('AlgorithmScheduler result for post engagement', {
                            totalCalls: algRes.totalCalls,
                            totalTranches: algRes.totalTranches,
                            callsArrLength: algRes.callsArr?.length || 0
                        });

                        // Relabel tasks from LINKEDIN_CLASSIC_PEOPLE_SEARCH to post_engagement
                        // Preserve control tasks (wake_up, start_week_cleanup, test_run_done)
                        const CONTROL_TASKS = new Set(['wake_up', 'start_week_cleanup', 'test_run_done']);
                        const relabeledArr = algRes.callsArr.map(tranche =>
                            tranche.map(task => CONTROL_TASKS.has(task.type) ? task : { ...task, type: 'post_engagement' })
                        );

                        if (taskSchedule.length === 0) {
                            taskSchedule = relabeledArr;
                            this.logger.info(`Scheduled ${algRes.totalCalls} post engagement calls in ${algRes.totalTranches} tranches`);
                        } else {
                            relabeledArr.forEach((tranche, index) => {
                                if (index < taskSchedule.length) {
                                    taskSchedule[index].push(...tranche);
                                } else {
                                    taskSchedule.push(tranche);
                                }
                            });
                            this.logger.info(`Merged ${algRes.totalCalls} post engagement calls into schedule`);
                        }
                    } else {
                        this.logger.info('API limits prevent post engagement task scheduling', {
                            apiLabel: api.api_label,
                            checkResult: apiCheck
                        });
                    }
                } else {
                    this.logger.warn('No API method found for LINKEDIN_CLASSIC_PEOPLE_SEARCH - cannot schedule post engagement');
                }
           }
       } catch (postEngagementError) {
           this.logger.warn('Post engagement scheduling skipped (table may not exist yet)', {
               error: postEngagementError.message
           });
       }


       /*
       // this activity should be related to a scheduled post engagement task and therefore shouldn't be related to the presence of an active voice context.
       let activeVoiceContextQuery = {
           text: `SELECT vc.id, vc."mediaAccountId", vc."formState"
                  FROM "voice_context" vc
                  WHERE vc."mediaAccountId" = $1
                  AND vc."formState" = 'active'
                  AND vc."styleSummary" IS NOT NULL`,
           values: [this.mediaAccountId]
       };
       let activeVoiceContext = await rawQuery(activeVoiceContextQuery, this.logger);
       this.logger.info(`Found ${activeVoiceContext.rowCount} active voice context for comment generation`);

       // Add comment generation as impromptu task (doesn't use Unipile, no rate limiting needed)
       if(activeVoiceContext.rowCount > 0){
            this.impromptuTasks.push({type: "GENERATE_COMMENT", calls: 1});
            this.logger.info('Added comment generation to impromptu tasks (runs independently of tranch schedule)');
       }
            */


       

       

       // Time-budget trim: after merging multiple API schedules, a single tranche may contain
       // tasks whose combined delay times exceed the configured tranche duration (maxLength).
       // Redistribute overflow tasks to later tranches, or drop them if we've exceeded maxCount.
       if (config.tranch.maxLength && taskSchedule.length > 0) {
           const maxTranchMs = config.tranch.maxLength * 60 * 1000;
           const BUDGET_CONTROL_TASKS = new Set(['wake_up', 'start_week_cleanup', 'start_day_cleanup', 'start_month_cleanup', 'test_run_done']);
           // Map relabeled task types back to their API config for delay lookup
           const TASK_TYPE_TO_API = { 'post_engagement': 'LINKEDIN_CLASSIC_PEOPLE_SEARCH' };

           for (let t = 0; t < taskSchedule.length; t++) {
               let estimatedMs = 0;
               const kept = [];
               const overflow = [];

               for (const task of taskSchedule[t]) {
                   if (BUDGET_CONTROL_TASKS.has(task.type)) {
                       kept.push(task);
                       continue;
                   }
                   const apiLabel = TASK_TYPE_TO_API[task.type] || task.type;
                   const apiCfg = config.APIs?.find(a => a.label === apiLabel);
                   const avgDelay = apiCfg ? (apiCfg.delay_min + apiCfg.delay_max) / 2 : 240000;
                   const taskTime = avgDelay * (task.calls || 1);

                   if (estimatedMs + taskTime <= maxTranchMs) {
                       kept.push(task);
                       estimatedMs += taskTime;
                   } else {
                       // Fit as many calls as possible, push the rest
                       const callsThatFit = Math.floor((maxTranchMs - estimatedMs) / avgDelay);
                       if (callsThatFit > 0) {
                           kept.push({ ...task, calls: callsThatFit });
                           estimatedMs += callsThatFit * avgDelay;
                           overflow.push({ ...task, calls: task.calls - callsThatFit });
                       } else {
                           overflow.push(task);
                       }
                   }
               }

               taskSchedule[t] = kept;

               if (overflow.length > 0) {
                   if (t + 1 < taskSchedule.length) {
                       taskSchedule[t + 1].unshift(...overflow);
                   } else if (taskSchedule.length < (config.tranch.maxCount || 5)) {
                       taskSchedule.push(overflow);
                   } else {
                       const droppedCalls = overflow.reduce((sum, tk) => sum + (tk.calls || 1), 0);
                       this.logger.warn(`Time budget: dropped ${droppedCalls} calls that exceed maximum tranches`, {
                           overflow: overflow.map(tk => ({ type: tk.type, calls: tk.calls }))
                       });
                   }
               }
           }

           // Ensure total tranches fit in the working window
           if (config.tranch.endTime && config.tranch.startTime) {
               const [budgetStartH, budgetStartM] = config.tranch.startTime.split(':').map(Number);
               const [budgetEndH, budgetEndM] = config.tranch.endTime.split(':').map(Number);
               const workingMinutes = (budgetEndH * 60 + budgetEndM) - (budgetStartH * 60 + budgetStartM);
               const avgSleepMin = ((config.tranch.sleepLengthMin || 3600000) + (config.tranch.sleepLengthMax || 10800000)) / 2 / 60000;
               const budgetTimePerTranch = config.tranch.maxLength + avgSleepMin;
               // Last tranche doesn't need a trailing sleep
               const maxFitting = Math.max(1, Math.floor((workingMinutes + avgSleepMin) / budgetTimePerTranch));

               if (taskSchedule.length > maxFitting) {
                   const dropped = taskSchedule.splice(maxFitting);
                   const droppedCalls = dropped.flat().filter(tk => !BUDGET_CONTROL_TASKS.has(tk.type)).reduce((sum, tk) => sum + (tk.calls || 1), 0);
                   this.logger.warn(`Time budget: trimmed to ${maxFitting} tranches to fit in ${workingMinutes}min window (dropped ${droppedCalls} calls)`);
               }
           }

           // Remove any now-empty trailing tranches
           while (taskSchedule.length > 1 && taskSchedule[taskSchedule.length - 1].length === 0) {
               taskSchedule.pop();
           }
       }

       // For test runs with no scheduled tasks, still need to call algorithmScheduler to get test_run_done
       if(taskSchedule.length === 0){
            this.logger.info(`No scheduled tasks for today for worker id: ${this.id}`);
            
            if(this.testId && config.dev.timeOutOverride){
                // Test workers need to call algorithmScheduler even with no tasks
                // to get proper day-of-week handling (Sunday cleanup, weekend, test_run_done)
                this.logger.info('Test worker with no tasks - calling algorithmScheduler for test_run_done');
                    taskSchedule = [[/*{type: "test_run_done", calls: 1}*/]]
            }
            
            if(taskSchedule.length === 0){
                taskSchedule = [[]]; // Ensure at least one empty tranche to avoid errors
            }
       }

      /*  if(accountData.invitesSentSynced !== true || accountData.invitesReceivedSynced !== true){
            //add invite sync task
            this.logger.info('Media account invites not synced - adding invite sync task', {
                invitesSentSynced: accountData.invitesSentSynced,
                invitesReceivedSynced: accountData.invitesReceivedSynced,
                mediaAccountId: this.mediaAccountId
            });
            taskSchedule[0].unshift({type: "invite_sync", calls: 1});
        }else{
            this.logger.info('Media account invites already synced - only pull most recent invites', {
                invitesSentSynced: accountData.invitesSentSynced,
                invitesReceivedSynced: accountData.invitesReceivedSynced,
                mediaAccountId: this.mediaAccountId
            });
            taskSchedule[0].unshift({type: "invite_sync_recent", calls: 1});

        }*/



       // Centralized wake_up injection: add a single wake_up to batch 0 if before start time.
       // This avoids duplicate wake_ups that occurred when each algorithmScheduler call
       // independently added its own wake_up during merges.
       if (config.tranch.startTime && taskSchedule.length > 0) {
           // Strip any wake_ups that individual schedulers may have added
           for (const tranche of taskSchedule) {
               for (let i = tranche.length - 1; i >= 0; i--) {
                   if (tranche[i].type === 'wake_up') tranche.splice(i, 1);
               }
           }

           const timezone = process.env.DAILY_PROCESS_TIMEZONE || 'America/New_York';
           const now = new Date();
           const localTimeString = now.toLocaleString('en-US', {
               timeZone: timezone,
               hour12: false,
               hour: '2-digit',
               minute: '2-digit'
           });
           const [currentHour, currentMinute] = localTimeString.split(':').map(Number);
           const [startHour, startMinute] = config.tranch.startTime.split(':').map(Number);
           const currentTimeInMinutes = currentHour * 60 + currentMinute;
           const startTimeInMinutes = startHour * 60 + startMinute;

           if (currentTimeInMinutes < startTimeInMinutes) {
               const waitTimeMs = (startTimeInMinutes - currentTimeInMinutes) * 60 * 1000;
               this.logger.info(`Adding single wake_up task: current ${currentHour}:${currentMinute}, start ${config.tranch.startTime} (${timezone})`);
               taskSchedule[0].unshift({ type: "wake_up", calls: 1, waiting: waitTimeMs });
           }
       }

       this.logger.info(`Returning ${taskSchedule.length} task batches for worker ${this.id}`);
       return taskSchedule;
       
   } catch (e) {
       this.logger.error(`Error fetching scheduled tasks for worker id: ${this.id}`, e);
       throw e;
   }
}

module.exports = {
    getScheduledTasks
}