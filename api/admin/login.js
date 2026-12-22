const { handleAdminLogin, sendJson } = require('../../lib/license-core');

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    return;
  }
  try {
    await handleAdminLogin(req, res);
  } catch (err) {
    sendJson(res, 500, { ok: false, error: err.message || 'Kesalahan server.' });
  }
};

