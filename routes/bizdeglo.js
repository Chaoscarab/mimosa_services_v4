const express = require('express');
const router = express.Router();
const { createRecord } = require('../utilities/database/postgres/queries/CorePgCRUD');
const { getManager } = require('../socket/ioServer');
const { AppLogger } = require('../utilities/winston/winston');
const config = require('@config');

const logger = new AppLogger({ ...config.winston, logDir: `${config.winston.logDir}/bizdeglo` });

router.post('/llm-outreach', async (req, res) => {
  try {
    const apiKey = req.headers['x-api-key'];
    if (!apiKey || apiKey !== process.env.BIZDEGLO_API_KEY) {
      return res.status(401).json({ success: false, error: 'Invalid API key' });
    }

    const { workerId, workerid, businessName, text, business_provider_id } = req.body || {};
    const resolvedWorkerId = workerId || workerid;

    if (!resolvedWorkerId) {
      return res.status(400).json({ success: false, error: 'workerId is required' });
    }

    if (!businessName || typeof businessName !== 'string' || !businessName.trim()) {
      return res.status(400).json({ success: false, error: 'businessName is required' });
    }

    const outreachText = typeof text === 'string' && text.trim() ? text.trim() : businessName.trim();

    const insertResult = await createRecord('llm_outreach', {
      workerId: String(resolvedWorkerId),
      businessName: businessName.trim(),
      text: outreachText,
      business_provider_id: business_provider_id || null,
      outreachDone: false
    }, logger);

    if (!insertResult?.success || !insertResult?.data?.length) {
      logger.error('Failed to create llm_outreach record', { body: req.body, insertResult });
      return res.status(500).json({ success: false, error: 'Failed to create outreach entry' });
    }

    const manager = getManager();
    const bizdegloWorkerId = process.env.BIZDEGLO_ID;
    if (manager && bizdegloWorkerId) {
      // Placeholder notification hook requested by product flow.
      manager.notifyWorker(String(bizdegloWorkerId), 'llm_outreach_updated');
    }

    return res.status(201).json({
      success: true,
      data: insertResult.data[0],
      message: 'LLM outreach entry created'
    });
  } catch (error) {
    logger.error('Error creating llm outreach entry', {
      message: error.message,
      stack: error.stack
    });
    return res.status(500).json({ success: false, error: 'Internal server error' });
  }
});

module.exports = router;