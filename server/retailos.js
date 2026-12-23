'use strict';
/* ============================================================
   RetailOS connection — the shop's own system (POS, credit, recovery).
   Turned on by three settings in .env:
     RETAILOS_API_URL          https://api.example.com
     RETAILOS_INTEGRATION_KEY  rtl_… (RetailOS desktop → Settings → Website)
     RETAILOS_SHOP_CODE        the shop's code in RetailOS
   What it does:
   - every website order is sent to RetailOS (retried until accepted);
   - RetailOS order steps (confirmed, on the way, delivered, cancelled)
     come back to the website order;
   - stock (and, if RETAILOS_SYNC_PRICES=1, prices) come from RetailOS,
     matched by SKU = RetailOS product code;
   - a logged-in customer can link their shop account by confirming their
     phone with the WhatsApp code RetailOS sends, and then see their
     balance, bills, payments and shop orders here.
   The integration key and customers' RetailOS tokens never reach the
   browser. Tokens are stored encrypted (AES-256-GCM).
   ============================================================ */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { db, tx, DB_PATH } = require('./db');

const RETRY_MINUTES = [1, 5, 15, 60, 180, 720];
const FINAL = new Set(['delivered', 'cancelled']);
// RetailOS step → website order status.
const STATUS_MAP = {
  open: 'pending',
  confirmed: 'confirmed',
  dispatched: 'shipped',
  fulfilled: 'confirmed',
  delivered: 'delivered',
  cancelled: 'cancelled'
};

db.exec(`
CREATE TABLE IF NOT EXISTS retailos_orders (
  order_id      INTEGER PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
  number        INTEGER,
  status        TEXT,
  status_note   TEXT NOT NULL DEFAULT '',
  attempts      INTEGER NOT NULL DEFAULT 0,
  next_try_at   INTEGER NOT NULL DEFAULT 0,
  last_error    TEXT NOT NULL DEFAULT '',
  sent_at       INTEGER,
  checked_at    INTEGER
);
CREATE TABLE IF NOT EXISTS retailos_links (
  user_id     INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  phone       TEXT NOT NULL,
  token_enc   TEXT NOT NULL,
  name        TEXT NOT NULL DEFAULT '',
  linked_at   INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);
`);

/** HTTPS, or plain HTTP only for a server on this machine (development). */
function safeUrl(url) {
  return /^https:\/\/[^\s/]+(\/[^\s]*)?$/.test(url) || /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(url);
}

function stored(key) {
  try { return db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value || ''; } catch { return ''; }
}

/** .env wins (for servers set up by a technician); otherwise the owner's
    choices from the dashboard (Connect RetailOS page). */
function config() {
  const fromEnv = Boolean(process.env.RETAILOS_API_URL);
  const url = (fromEnv ? process.env.RETAILOS_API_URL : stored('retailos_url')).replace(/\/+$/, '');
  const sealed = stored('retailos_key_enc');
  const key = fromEnv ? (process.env.RETAILOS_INTEGRATION_KEY || '') : ((sealed && open(sealed)) || '');
  const shop = ((fromEnv ? process.env.RETAILOS_SHOP_CODE : stored('retailos_shop')) || '').trim().toLowerCase();
  const syncPrices = fromEnv ? process.env.RETAILOS_SYNC_PRICES === '1' : stored('retailos_sync_prices') === '1';
  const enabled = safeUrl(url) && key.startsWith('rtl_') && shop.length > 0;
  return { url, key, shop, enabled, syncPrices, source: fromEnv ? 'env' : 'settings' };
}

function enabled() {
  return config().enabled;
}

class RetailOSError extends Error {
  constructor(status, code, message) {
    super(message || code);
    this.status = status;
    this.code = code;
  }
}

/** One call to RetailOS with a timeout. `auth` is the integration key or a customer token. */
async function call(method, path, { auth, body, fetchImpl = globalThis.fetch, base } = {}) {
  const url = base || config().url;
  const res = await fetchImpl(`${url}${path}`, {
    method,
    headers: {
      accept: 'application/json',
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(auth ? { authorization: `Bearer ${auth}` } : {})
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
    redirect: 'error'
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!res.ok) throw new RetailOSError(res.status, json?.error || 'error', json?.message);
  return json;
}

/* ---------- token encryption (customer tokens at rest) ---------- */
/** Secret for sealing tokens and keys at rest: RETAILOS_TOKEN_SECRET, or a
    random one kept next to the database (created once, owner-only file). */
let masterSecret = null;
function secret() {
  if (process.env.RETAILOS_TOKEN_SECRET) return process.env.RETAILOS_TOKEN_SECRET;
  if (masterSecret) return masterSecret;
  const file = path.join(path.dirname(DB_PATH), 'secret.key');
  try {
    masterSecret = fs.readFileSync(file, 'utf8').trim();
  } catch {
    masterSecret = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(file, masterSecret, { mode: 0o600, flag: 'wx' });
  }
  return masterSecret;
}
function tokenKey() {
  return crypto.createHash('sha256').update(`retailos-token:${secret()}`).digest();
}
function seal(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', tokenKey(), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64url')).join('.');
}
function open(sealed) {
  try {
    const [iv, tag, enc] = sealed.split('.').map((s) => Buffer.from(s, 'base64url'));
    const d = crypto.createDecipheriv('aes-256-gcm', tokenKey(), iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
  } catch {
    return null;
  }
}

/* ---------- orders: website → RetailOS ---------- */

/** Queue a new website order for RetailOS (call right after it is placed). */
function queueOrder(orderId) {
  if (!enabled()) return;
  db.prepare('INSERT OR IGNORE INTO retailos_orders (order_id) VALUES (?)').run(orderId);
}

function orderPayload(order) {
  const items = db.prepare(`SELECT oi.qty, p.sku FROM order_items oi LEFT JOIN products p ON p.id = oi.product_id
                            WHERE oi.order_id = ?`).all(order.id);
  const lines = items.filter((i) => i.sku).map((i) => ({ code: i.sku, quantity: i.qty }));
  const pay = order.payment_method === 'bank' ? 'bank transfer' : 'cash on delivery';
  return {
    reference: order.code,
    customer: { name: order.customer_name, phone: order.phone, city: order.city, address: order.address },
    lines,
    note: [`Total Rs ${(order.total / 100).toFixed(2)}, ${pay}`, order.notes].filter(Boolean).join('. ').slice(0, 900),
    delivery_address: `${order.address}, ${order.city}`.slice(0, 300)
  };
}

/** Send orders that RetailOS has not accepted yet. Returns how many were accepted. */
async function pushOrders({ fetchImpl, now = Date.now() } = {}) {
  const { key } = config();
  const due = db.prepare(`SELECT o.*, r.attempts FROM retailos_orders r JOIN orders o ON o.id = r.order_id
                          WHERE r.sent_at IS NULL AND r.next_try_at <= ? ORDER BY o.id LIMIT 20`).all(now);
  let sent = 0;
  for (const order of due) {
    const payload = orderPayload(order);
    try {
      if (!payload.lines.length) throw new RetailOSError(400, 'no_codes', 'no item has a SKU known to RetailOS');
      const out = await call('POST', '/v1/integration/orders', { auth: key, body: payload, fetchImpl });
      db.prepare(`UPDATE retailos_orders SET number = ?, status = ?, status_note = ?, sent_at = ?, checked_at = ?, last_error = ''
                  WHERE order_id = ?`).run(out.number, out.status, out.status_note || '', now, now, order.id);
      sent += 1;
    } catch (err) {
      // 4xx other than 429 will not fix itself: keep trying, but slowly, and show it to the owner.
      const step = RETRY_MINUTES[Math.min(order.attempts, RETRY_MINUTES.length - 1)];
      db.prepare(`UPDATE retailos_orders SET attempts = attempts + 1, next_try_at = ?, last_error = ? WHERE order_id = ?`)
        .run(now + step * 60_000, String(err.message || err).slice(0, 300), order.id);
    }
  }
  return sent;
}

/** Bring RetailOS order steps back to website orders. */
async function pullStatuses({ fetchImpl, now = Date.now() } = {}) {
  const { key } = config();
  const waiting = db.prepare(`SELECT o.id, o.code, o.status FROM retailos_orders r JOIN orders o ON o.id = r.order_id
                              WHERE r.sent_at IS NOT NULL AND o.status NOT IN ('delivered','cancelled')
                              ORDER BY r.checked_at LIMIT 100`).all();
  if (!waiting.length) return 0;
  const list = await call('GET', `/v1/integration/orders?references=${waiting.map((o) => encodeURIComponent(o.code)).join(',')}`,
    { auth: key, fetchImpl });
  const byCode = new Map(waiting.map((o) => [o.code, o]));
  let changed = 0;
  tx(() => {
    for (const s of list || []) {
      const o = byCode.get(s.reference);
      if (!o) continue;
      db.prepare('UPDATE retailos_orders SET status = ?, status_note = ?, checked_at = ? WHERE order_id = ?')
        .run(s.status, s.status_note || '', now, o.id);
      const status = STATUS_MAP[s.status];
      if (status && status !== o.status && !FINAL.has(o.status)) {
        db.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?').run(status, now, o.id);
        changed += 1;
      }
    }
  });
  return changed;
}

/* ---------- stock and prices: RetailOS → website ---------- */
async function syncCatalog({ fetchImpl, now = Date.now() } = {}) {
  const { key, syncPrices } = config();
  const items = await call('GET', '/v1/integration/products', { auth: key, fetchImpl });
  let updated = 0;
  tx(() => {
    const find = db.prepare('SELECT id, stock, price FROM products WHERE sku = ? AND deleted_at IS NULL');
    const setStock = db.prepare('UPDATE products SET stock = ?, updated_at = ? WHERE id = ?');
    const setPrice = db.prepare('UPDATE products SET price = ?, updated_at = ? WHERE id = ?');
    const move = db.prepare(`INSERT INTO stock_movements (product_id, delta, stock_after, reason, ref, user_id, created_at)
                             VALUES (?, ?, ?, 'Synced from RetailOS', '', NULL, ?)`);
    for (const it of Array.isArray(items) ? items : []) {
      if (typeof it?.code !== 'string' || !it.code) continue;
      const p = find.get(it.code);
      if (!p) continue;
      const stock = Number.isSafeInteger(it.stock) ? Math.max(0, Math.min(it.stock, 10_000_000)) : null;
      if (stock !== null && stock !== p.stock) {
        setStock.run(stock, now, p.id);
        move.run(p.id, stock - p.stock, stock, now);
        updated += 1;
      }
      const price = it.retail_price;
      if (syncPrices && Number.isSafeInteger(price) && price > 0 && price <= 1_000_000_000_00 && price !== p.price) {
        setPrice.run(price, now, p.id);
        updated += 1;
      }
    }
  });
  return updated;
}

/* ---------- background loop ---------- */
// Tests shorten these; production uses one minute and five minutes.
const INTERVAL_MS = Math.max(200, Number(process.env.RETAILOS_INTERVAL_MS) || 60_000);
const CATALOG_MS = Math.max(200, Number(process.env.RETAILOS_CATALOG_MS) || 5 * 60_000);
let timer = null;
let lastCatalog = 0;
const state = { lastRunAt: null, lastError: '' };

// One run at a time: an order placed while a run is busy waits for the next
// run (started straight after), so an order is never sent twice at once.
let running = null;
let rerun = false;
async function runOnce(opts = {}) {
  if (running) {
    rerun = true;
    if (opts.fullSync) lastCatalog = 0;
    return running;
  }
  running = runInner(opts).finally(() => { running = null; });
  await running;
  if (rerun) { rerun = false; await runOnce(); }
}

async function runInner(opts = {}) {
  if (!enabled()) return;
  const now = opts.now || Date.now();
  if (opts.fullSync) lastCatalog = 0;
  try {
    await pushOrders(opts);
    await pullStatuses(opts);
    if (now - lastCatalog > CATALOG_MS) {
      await syncCatalog(opts);
      lastCatalog = now;
    }
    state.lastError = '';
  } catch (err) {
    state.lastError = String(err.message || err).slice(0, 300);
  }
  state.lastRunAt = now;
}

/** Try an address, shop and key without saving them. */
async function testConnection({ url, key }, opts = {}) {
  if (!safeUrl(url)) return { ok: false, problem: 'The address must start with https:// (for example https://api.myshop.pk).' };
  if (!key.startsWith('rtl_')) return { ok: false, problem: 'The key starts with rtl_. Copy it again from RetailOS → Settings → Website.' };
  try {
    const items = await call('GET', '/v1/integration/products', { auth: key, base: url, ...opts });
    const list = Array.isArray(items) ? items : [];
    const known = new Set(db.prepare("SELECT sku FROM products WHERE deleted_at IS NULL AND sku != ''").all().map((r) => r.sku));
    return { ok: true, products: list.length, matched: list.filter((i) => known.has(i.code)).length };
  } catch (err) {
    if (err instanceof RetailOSError && err.status === 401) return { ok: false, problem: 'RetailOS did not accept this key. It may have been stopped; make a new one.' };
    if (err instanceof RetailOSError) return { ok: false, problem: `RetailOS answered with an error (${err.status}).` };
    return { ok: false, problem: 'Could not reach this address. Check it and the internet connection.' };
  }
}

/** Save the dashboard's connection (the key is stored sealed). */
function saveConnection({ url, shop, key, syncPrices }) {
  const upd = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  tx(() => {
    upd.run('retailos_url', url);
    upd.run('retailos_shop', shop);
    upd.run('retailos_sync_prices', syncPrices ? '1' : '0');
    if (key) {
      upd.run('retailos_key_enc', seal(key));
      upd.run('retailos_key_hint', key.slice(-4));
    }
  });
  lastCatalog = 0;
}

function disconnect() {
  db.prepare("DELETE FROM settings WHERE key IN ('retailos_url','retailos_shop','retailos_key_enc','retailos_key_hint','retailos_sync_prices')").run();
}

function start() {
  if (timer) return;
  // Always ticking: the owner may connect RetailOS later from the dashboard.
  timer = setInterval(() => { runOnce().catch(() => {}); }, INTERVAL_MS);
  timer.unref();
  runOnce().catch(() => {});
}

/** For the owner dashboard. */
function status() {
  const counts = db.prepare(`SELECT
      SUM(CASE WHEN sent_at IS NULL THEN 1 ELSE 0 END) AS waiting,
      SUM(CASE WHEN sent_at IS NOT NULL THEN 1 ELSE 0 END) AS sent
    FROM retailos_orders`).get();
  const failing = db.prepare(`SELECT o.code, r.attempts, r.last_error FROM retailos_orders r JOIN orders o ON o.id = r.order_id
                              WHERE r.sent_at IS NULL AND r.attempts > 0 ORDER BY o.id DESC LIMIT 10`).all();
  const c = config();
  return {
    enabled: c.enabled, source: c.source, url: c.url, shop: c.shop, syncPrices: c.syncPrices,
    keyHint: c.source === 'env' ? (c.key ? c.key.slice(-4) : '') : stored('retailos_key_hint'),
    waiting: counts.waiting || 0, sent: counts.sent || 0, failing, ...state
  };
}

/* ---------- customer account link ---------- */
const LINK_DAYS = 29; // RetailOS customer sessions last 30 days

function linkFor(userId) {
  const row = db.prepare('SELECT * FROM retailos_links WHERE user_id = ?').get(userId);
  if (!row) return null;
  if (row.expires_at < Date.now()) {
    db.prepare('DELETE FROM retailos_links WHERE user_id = ?').run(userId);
    return null;
  }
  const token = open(row.token_enc);
  if (!token) {
    db.prepare('DELETE FROM retailos_links WHERE user_id = ?').run(userId);
    return null;
  }
  return { ...row, token };
}

async function requestCode(phone, opts = {}) {
  await call('POST', '/v1/customer/code', { body: { shop_code: config().shop, phone }, ...opts });
}

async function link(userId, phone, code, opts = {}) {
  const out = await call('POST', '/v1/customer/login', { body: { shop_code: config().shop, phone, code }, ...opts });
  if (typeof out?.access_token !== 'string') throw new RetailOSError(502, 'bad_reply');
  const now = Date.now();
  db.prepare(`INSERT INTO retailos_links (user_id, phone, token_enc, name, linked_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT(user_id) DO UPDATE SET phone = excluded.phone, token_enc = excluded.token_enc,
                name = excluded.name, linked_at = excluded.linked_at, expires_at = excluded.expires_at`)
    .run(userId, phone, seal(out.access_token), String(out.name || '').slice(0, 200), now, now + LINK_DAYS * 86_400_000);
  return { name: out.name, shopName: out.shop_name };
}

async function unlink(userId, opts = {}) {
  const l = linkFor(userId);
  db.prepare('DELETE FROM retailos_links WHERE user_id = ?').run(userId);
  if (l) await call('POST', '/v1/customer/logout', { auth: l.token, ...opts }).catch(() => {});
}

/** Balance, bills, payments and orders from RetailOS; null when not linked. */
async function account(userId, opts = {}) {
  const l = linkFor(userId);
  if (!l) return null;
  try {
    const [statement, bills, payments, orders] = await Promise.all([
      call('GET', '/v1/customer/statement', { auth: l.token, ...opts }),
      call('GET', '/v1/customer/bills', { auth: l.token, ...opts }),
      call('GET', '/v1/customer/payments', { auth: l.token, ...opts }),
      call('GET', '/v1/customer/orders', { auth: l.token, ...opts })
    ]);
    return { statement, bills, payments, orders };
  } catch (err) {
    if (err.status === 401) {
      db.prepare('DELETE FROM retailos_links WHERE user_id = ?').run(userId);
      return null;
    }
    throw err;
  }
}

module.exports = {
  config, enabled, safeUrl, testConnection, saveConnection, disconnect, queueOrder, pushOrders, pullStatuses, syncCatalog, runOnce, start, status,
  requestCode, link, unlink, account, linkFor, RetailOSError, STATUS_MAP, _seal: seal, _open: open
};
