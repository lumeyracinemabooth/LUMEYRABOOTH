const {
  handleAdminGetLicenses,
  handleAdminCreateLicenses,
  sendJson,
} = require('../../lib/license-core');

module.exports = async (req, res) => {
  try {
    if (req.method === 'GET') {
      await handleAdminGetLicenses(req, res);
      return;
    }
    if (req.method === 'POST') {
      await handleAdminCreateLicenses(req, res);
      return;
    }
    sendJson(res, 405, { ok: false, error: 'Method not allowed' });
  } catch (err) {
    sendJson(res, 500, { ok: false, error: err.message || 'Kesalahan server.' });
  }
};

