const express = require('express');
const router = express.Router();
const { getManager } = require('../socket/ioServer');
const { updateRecord, rawQuery } = require('../utilities/database/postgres/queries/CorePgCRUD');
const { AppLogger } = require('../utilities/winston/winston');
const config = require('@config');

const logger = new AppLogger({ ...config.winston, logDir: `${config.winston.logDir}/workerNotify` });

/**
 * POST /api/worker/log-request
 * Headers: token | x-api-key | authorization: Bearer <token>
 */
router.post('/log-request', (req, res) => {
  const headerToken = req.headers.token ||
    req.headers['x-api-key'] ||
    req.headers.authorization?.replace('Bearer ', '');

  if (!headerToken) {
    return res.status(400).json({ success: false, error: 'Token is required in request headers' });
  }

  // Explicit console logging as requested.
  console.log('[worker/log-request] Incoming request', {
    method: req.method,
    path: req.originalUrl,
    ip: req.ip,
    token: headerToken,
    body: req.body,
    query: req.query,
    timestamp: new Date().toISOString(),
  });

  return res.status(200).json({
    success: true,
    message: 'Request logged successfully',
  });
});

/**
 * POST /api/worker/notify
 * Body: { mediaAccountId, action, form, formId }
 *   action: 'create' | 'update' | 'delete' | 'activate' | 'deactivate'
 *   form: 'post' | 'campaign'
 *   formId: (optional) the record ID affected
 */
router.post('/notify', async (req, res) => {
  try {
    const { mediaAccountId, action, form, formId, campaignType } = req.body;
    const workspaceId = req.workspaceId;

    if (!mediaAccountId || !action || !form) {
      return res.status(400).json({ success: false, error: 'mediaAccountId, action, and form are required' });
    }

    const validActions = ['create', 'update', 'delete', 'activate', 'deactivate'];
    const validForms = ['post', 'campaign'];
    if (!validActions.includes(action) || !validForms.includes(form)) {
      return res.status(400).json({ success: false, error: 'Invalid action or form type' });
    }

    const manager = getManager();
    if (!manager) {
      return res.status(503).json({ success: false, error: 'Worker manager not available' });
    }

    // For campaign actions, update the DB first across supported campaign tables
    if (form === 'campaign' && (action === 'activate' || action === 'deactivate' || action === 'update' || action === 'delete')) {
      if (!formId) {
        return res.status(400).json({ success: false, error: 'formId is required for campaign actions' });
      }

      const campaignTables = [
        'snpeoplesearch_connectionmessage',
        'cpeoplesearch_connectionmessage',
        'snpeoplesearch_llmoutreach',
        'cpeoplesearch_llmoutreach'
      ];

      let updated = false;

      for (const tableName of campaignTables) {
        let query = null;

        if (action === 'activate' || action === 'deactivate') {
          const isActive = action === 'activate';
          query = {
            text: `UPDATE "${tableName}" SET "isActive" = $1, "updatedAt" = NOW() WHERE id = $2`,
            values: [isActive, formId],
          };
        } else if (action === 'update') {
          const { scheduledDate } = req.body;
          query = {
            text: `UPDATE "${tableName}" SET "scheduledDate" = $1, "updatedAt" = NOW() WHERE id = $2`,
            values: [scheduledDate || null, formId],
          };
        } else if (action === 'delete') {
          query = {
            text: `DELETE FROM "${tableName}" WHERE id = $1`,
            values: [formId],
          };
        }

        if (!query) continue;

        const result = await rawQuery(query, logger);
        if (result?.rowCount > 0) {
          updated = true;
          break;
        }
      }

      if (!updated) {
        logger.error('Failed to update campaign status in any campaign table', { formId, action });
        return res.status(404).json({ success: false, error: 'Campaign not found' });
      }

      logger.info(`Campaign ${formId} ${action}d`, { workspaceId, mediaAccountId });
    }

    // Forward message to the worker thread
    const result = manager.sendFormUpdate(workspaceId, mediaAccountId, action, form, formId, campaignType || null);

    // Emit socket event so frontend gets notified
    manager.emitWorkerEvent(workspaceId, mediaAccountId, 'campaign_updated', {
      action,
      form,
      formId,
      campaignType: campaignType || null,
    });

    res.json({ success: true, ...result });
  } catch (error) {
    logger.error('Worker notify error:', error);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

module.exports = router;
