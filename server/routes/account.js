'use strict';
/* "My shop account": a logged-in customer links their RetailOS account by
   confirming their phone with the WhatsApp code the shop sends, then sees
   their balance, bills, payments and shop orders. The RetailOS token stays
   on this server (encrypted); the browser never sees it. */
const express = require('express');
const S = require('../security');
const limits = require('../limits');
const R = require('../retailos');

const router = express.Router();
router.use(S.requireUser);

function fail(res, err) {
  if (err instanceof R.RetailOSError) {
    if (err.status === 429) return res.status(429).json({ error: 'Too many tries. Please wait a few minutes.' });
    if (err.status === 401) return res.status(400).json({ error: 'That code is not right or has expired.', field: 'code' });
  }
  return res.status(502).json({ error: 'The shop system is not reachable right now. Please try again later.' });
}

router.get('/', async (req, res) => {
  if (!R.enabled()) return res.json({ available: false });
  try {
    const data = await R.account(req.user.id);
    if (!data) return res.json({ available: true, linked: false, phone: req.user.phone || '' });
    return res.json({ available: true, linked: true, ...data });
  } catch (err) {
    return fail(res, err);
  }
});

router.post('/code', limits.shopCode, async (req, res) => {
  if (!R.enabled()) return res.status(503).json({ error: 'Not available.' });
  const phone = S.phone(req.body, 'phone', true);
  try {
    await R.requestCode(phone);
  } catch (err) {
    return fail(res, err);
  }
  // Same answer whether or not the number is the shop's customer.
  return res.status(202).json({ ok: true });
});

router.post('/link', limits.shopLink, async (req, res) => {
  if (!R.enabled()) return res.status(503).json({ error: 'Not available.' });
  const phone = S.phone(req.body, 'phone', true);
  const code = S.str(req.body, 'code', { max: 6, required: true, label: 'Code' });
  if (!/^\d{6}$/.test(code)) throw Object.assign(new S.ValidationError('The code is 6 digits.'), { field: 'code' });
  try {
    const out = await R.link(req.user.id, phone, code);
    S.audit(req, 'shop_account_linked', 'user', String(req.user.id));
    return res.json({ ok: true, name: out.name, shopName: out.shopName });
  } catch (err) {
    return fail(res, err);
  }
});

router.post('/unlink', async (req, res) => {
  await R.unlink(req.user.id);
  S.audit(req, 'shop_account_unlinked', 'user', String(req.user.id));
  res.json({ ok: true });
});

module.exports = router;
