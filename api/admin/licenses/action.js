const { handleAdminAction, sendJson } = require('../../../lib/license-core');

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    return;
  }
  try {
    await handleAdminAction(req, res);
  } catch (err) {
    sendJson(res, 500, { ok: false, error: err.message || 'Kesalahan server.' });
  }
};

