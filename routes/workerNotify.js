const express = require('express');
const router = express.Router();
const { getManager } = require('../socket/ioServer');
const { updateRecord, rawQuery } = require('../utilities/database/postgres/queries/CorePgCRUD');
const { AppLogger } = require('../utilities/winston/winston');
const config = require('@config');

const logger = new AppLogger({ ...config.winston, logDir: `${config.winston.logDir}/workerNotify` });

/**
 * POST /api/worker/notify
 * Body: { mediaAccountId, action, form, formId }
 *   action: 'create' | 'update' | 'delete' | 'activate' | 'deactivate'
 *   form: 'post' | 'campaign'
 *   formId: (optional) the record ID affected
 */
router.post('/notify', async (req, res) => {
  try {
    const { mediaAccountId, action, form, formId } = req.body;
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

    // For campaign activate/deactivate, update the DB first
    if (form === 'campaign' && (action === 'activate' || action === 'deactivate')) {
      if (!formId) {
        return res.status(400).json({ success: false, error: 'formId is required for campaign activate/deactivate' });
      }
      const isActive = action === 'activate';
      const updateResult = await rawQuery({
        text: `UPDATE "snpeoplesearch_connectionmessage" SET "isActive" = $1, "updatedAt" = NOW() WHERE id = $2`,
        values: [isActive, formId],
      }, logger);

      if (!updateResult || updateResult.error) {
        logger.error('Failed to update campaign status', { formId, action, error: updateResult?.error });
        return res.status(500).json({ success: false, error: 'Failed to update campaign status' });
      }

      logger.info(`Campaign ${formId} ${action}d`, { workspaceId, mediaAccountId });
    }

    // Forward message to the worker thread
    const result = manager.sendFormUpdate(workspaceId, mediaAccountId, action, form, formId);

    // Emit socket event so frontend gets notified
    manager.emitWorkerEvent(workspaceId, mediaAccountId, 'campaign_updated', {
      action,
      form,
      formId,
    });

    res.json({ success: true, ...result });
  } catch (error) {
    logger.error('Worker notify error:', error);
    res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

module.exports = router;
