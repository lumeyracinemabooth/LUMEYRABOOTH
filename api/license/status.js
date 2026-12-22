const { handleStatus, sendJson } = require('../../lib/license-core');

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, active: false, error: 'Method not allowed' });
    return;
  }
  try {
    await handleStatus(req, res);
  } catch (err) {
    sendJson(res, 500, { ok: false, active: false, error: err.message || 'Kesalahan server.' });
  }
};

